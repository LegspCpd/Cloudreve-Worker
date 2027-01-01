/**
 * Shared HTTP scenario suite for the runtime simulation.
 *
 * The same suite runs unchanged against all three platform runtimes
 * (Cloudflare Workers via wrangler dev / workerd, the EdgeOne Pages Node cloud
 * function, and the Vercel Node function behind its Build Output route table)
 * so a platform-specific regression fails on that platform instead of hiding
 * behind the shared unit tests:
 *
 *   1. static / SPA serving and the missing-asset 404 rule
 *   2. anonymous API envelopes and the public config contract
 *   3. cold-start bootstrap (migrations + settings seed) and the env admin
 *   4. authenticated flow: file CRUD, share roundtrip (create -> anonymous
 *      info/listing -> delete), recycle bin (trash list -> restore), WebDAV
 *      account + PROPFIND/MKCOL/DELETE, settings read/write with immediate
 *      cache invalidation, registration toggle, second-user session, logout
 *   5. admin diagnostics (kv-status / db-status / edge-cache-status) whose
 *      payloads the caller asserts per platform
 *
 * It only relies on the HTTP contract the frontend and desktop clients use, so
 * it stays valid for every runtime without platform branches in here.
 */

export async function runSuite({ base, adminEmail, adminPassword, tag, log = () => {}, timeoutMs = 30_000 }) {
  const results = [];
  const state = { adminToken: null, diag: {} };
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: Boolean(ok), detail });
    log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` - ${detail}`}`);
  };

  const req = async (method, pathname, { body, token, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (body !== undefined) h.set('content-type', 'application/json');
    if (token) h.set('authorization', `Bearer ${token}`);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}${pathname}`, {
        method,
        headers: h,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'manual',
        signal: ac.signal,
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* non-JSON response (static file, 401 challenge, ...) */
      }
      return { status: res.status, headers: res.headers, text, json };
    } finally {
      clearTimeout(timer);
    }
  };

  /** Envelope sanity: { code: 0 } and (by default) data present. */
  const envelope = (name, r, { needData = true } = {}) => {
    const ok =
      r.json !== null &&
      typeof r.json === 'object' &&
      r.json.code === 0 &&
      (!needData || r.json.data !== undefined);
    check(`${name}: envelope code 0`, ok, `status=${r.status} body=${r.text.slice(0, 160)}`);
    return ok;
  };

  // ---------- 1. static / SPA ----------
  log('-- static & SPA --');
  const root = await req('GET', '/', { headers: { accept: 'text/html' } });
  check(
    'static: GET / serves the HTML shell',
    root.status === 200 && /text\/html/i.test(root.headers.get('content-type') ?? '') && root.text.includes('id="root"'),
    `status=${root.status} ct=${root.headers.get('content-type')}`,
  );

  const spa = await req('GET', `/sim-route-${tag}`, { headers: { accept: 'text/html' } });
  check(
    'static: unknown navigation route falls back to the shell',
    spa.status === 200 && /text\/html/i.test(spa.headers.get('content-type') ?? '') && spa.text.includes('id="root"'),
    `status=${spa.status} ct=${spa.headers.get('content-type')}`,
  );

  const missingAsset = await req('GET', `/assets/sim-missing-${tag}.js`);
  check(
    'static: missing /assets file is a 404, never the shell',
    missingAsset.status === 404 && !/text\/html/i.test(missingAsset.headers.get('content-type') ?? ''),
    `status=${missingAsset.status} ct=${missingAsset.headers.get('content-type')} body=${missingAsset.text.slice(0, 80)}`,
  );

  const manifest = await req('GET', '/manifest.json');
  check(
    'manifest.json: served by the backend as JSON',
    manifest.status === 200 &&
      manifest.json !== null &&
      typeof manifest.json.name === 'string' &&
      Array.isArray(manifest.json.icons),
    `status=${manifest.status} ct=${manifest.headers.get('content-type')}`,
  );

  // ---------- 2. anonymous API ----------
  log('-- anonymous API --');
  const ping = await req('GET', '/api/v4/site/ping');
  if (envelope('ping', ping)) {
    check('ping: version string', typeof ping.json.data === 'string' && ping.json.data.length > 0, JSON.stringify(ping.json.data));
  }
  check(
    'security headers: nosniff on API responses',
    ping.headers.get('x-content-type-options') === 'nosniff',
    `got=${ping.headers.get('x-content-type-options')}`,
  );

  const basic = await req('GET', '/api/v4/site/config/basic');
  if (envelope('config/basic', basic)) {
    const d = basic.json.data ?? {};
    check('config/basic: site title present', typeof d.title === 'string' && d.title.length > 0, JSON.stringify(d.title));
    check('config/basic: anonymous visitor flagged', d.user?.anonymous === true, JSON.stringify(d.user)?.slice(0, 120));
    check(
      'config/basic: custom_nav_items is an array or absent',
      d.custom_nav_items === undefined || Array.isArray(d.custom_nav_items),
      `typeof=${typeof d.custom_nav_items}`,
    );
  }

  const loginCfg = await req('GET', '/api/v4/site/config/login');
  if (envelope('config/login', loginCfg, { needData: false })) {
    const d = loginCfg.json.data ?? {};
    check(
      'config/login: registration closed by default, authn present',
      d.register_enabled === false && 'authn' in d,
      JSON.stringify(d).slice(0, 140),
    );
  }

  const explorer = await req('GET', '/api/v4/site/config/explorer');
  if (envelope('config/explorer', explorer, { needData: false })) {
    const d = explorer.json.data ?? {};
    check(
      'config/explorer: viewer fields keep their JSON types',
      (d.file_viewers === undefined || Array.isArray(d.file_viewers)) &&
        (d.custom_props === undefined || Array.isArray(d.custom_props)) &&
        (d.default_viewer_mapping === undefined ||
          (typeof d.default_viewer_mapping === 'object' && !Array.isArray(d.default_viewer_mapping))) &&
        (d.thumbnail_width === undefined || typeof d.thumbnail_width === 'number') &&
        (d.thumbnail_height === undefined || typeof d.thumbnail_height === 'number'),
      JSON.stringify(d).slice(0, 160),
    );
  }

  envelope('config/app', await req('GET', '/api/v4/site/config/app'), { needData: false });

  const captcha = await req('GET', '/api/v4/site/captcha');
  if (envelope('captcha', captcha)) {
    check(
      'captcha: svg data URL and ticket (session KV roundtrip)',
      typeof captcha.json.data?.image === 'string' &&
        captcha.json.data.image.startsWith('data:image') &&
        typeof captcha.json.data?.ticket === 'string' &&
        captcha.json.data.ticket.length > 0,
      JSON.stringify(captcha.json.data).slice(0, 120),
    );
  }

  const unknown = await req('GET', '/api/v4/__sim_missing__');
  check(
    'unknown API endpoint: non-zero error envelope',
    unknown.json !== null && typeof unknown.json.code === 'number' && unknown.json.code !== 0 && typeof unknown.json.msg === 'string',
    `status=${unknown.status} body=${unknown.text.slice(0, 120)}`,
  );

  const badLink = await req('GET', '/f/000000/nope.bin');
  check(
    'direct link miss: HTTP 404 with an error envelope',
    badLink.status === 404 && badLink.json !== null && typeof badLink.json.code === 'number' && badLink.json.code !== 0,
    `status=${badLink.status} body=${badLink.text.slice(0, 120)}`,
  );

  const dav = await req('PROPFIND', '/dav', { headers: { depth: '0' } });
  check(
    'WebDAV /dav: 401 challenge from the router (not a static 405)',
    dav.status === 401 && /basic/i.test(dav.headers.get('www-authenticate') ?? ''),
    `status=${dav.status} www-auth=${dav.headers.get('www-authenticate')}`,
  );

  // ---------- 3. bootstrap + admin ----------
  log('-- bootstrap & admin --');
  const login = await req('POST', '/api/v4/session/token', {
    body: { email: adminEmail, password: adminPassword },
  });
  let adminToken = null;
  if (envelope('env admin login (cold-start bootstrap)', login)) {
    adminToken = login.json.data?.token?.access_token ?? null;
    check(
      'admin login: access and refresh tokens issued',
      typeof adminToken === 'string' &&
        adminToken.length > 0 &&
        typeof login.json.data?.token?.refresh_token === 'string' &&
        login.json.data.token.refresh_token.length > 0,
      JSON.stringify(login.json.data?.token)?.slice(0, 120),
    );
    check(
      'admin login: identity matches the env admin',
      login.json.data?.user?.email === adminEmail.toLowerCase() &&
        login.json.data?.user?.anonymous !== true &&
        typeof login.json.data?.user?.id === 'string' &&
        login.json.data.user.id.length > 0,
      JSON.stringify(login.json.data?.user)?.slice(0, 140),
    );
    state.adminToken = adminToken;
  }
  if (!adminToken) {
    log('admin login failed; skipping the authenticated part of the suite');
    return { results, state };
  }

  const me = await req('GET', '/api/v4/user/me', { token: adminToken });
  if (envelope('user/me', me)) {
    check(
      'user/me: authenticated identity matches the login response',
      me.json.data?.anonymous !== true &&
        typeof me.json.data?.id === 'string' &&
        me.json.data.id.length > 0 &&
        me.json.data.id === login.json.data?.user?.id,
      JSON.stringify(me.json.data)?.slice(0, 140),
    );
  }

  // A default storage policy is required even for folders: creating entries
  // resolves a storage policy through the filesystem. Nothing here touches
  // object storage; the rule only has to exist for the database-side file
  // operations. The first policy created becomes the site default.
  const policy = await req('PUT', '/api/v4/admin/policy', {
    token: adminToken,
    body: {
      name: 'Sim S3',
      type: 's3',
      server: 'https://s3.sim.example.com',
      bucket_name: 'sim',
      access_key: 'sim-access-key',
      secret_key: 'sim-secret-key',
      is_private: true,
    },
  });
  envelope('create default storage policy', policy, { needData: false });

  const listMy = async () => {
    const r = await req('GET', '/api/v4/file?uri=cloudreve%3A%2F%2Fmy%2F&page=0&page_size=100', {
      token: adminToken,
    });
    const objects = r.json?.data?.objects ?? r.json?.data?.files ?? [];
    return { r, objects };
  };

  const folder = `sim-${tag}`;
  envelope(
    'file/create folder',
    await req('POST', '/api/v4/file/create', {
      token: adminToken,
      body: { uri: `cloudreve://my/${folder}`, type: 'folder' },
    }),
    { needData: false },
  );
  {
    const { r, objects } = await listMy();
    envelope('file list', r, { needData: false });
    check('file list: new folder visible', objects.some((o) => o?.name === folder), JSON.stringify(objects).slice(0, 200));
  }

  // Share roundtrip: create -> anonymous info -> anonymous directory listing
  // -> delete; proves the share navigator visit path on every runtime.
  const shareCreate = await req('PUT', '/api/v4/share', {
    token: adminToken,
    body: { uri: `cloudreve://my/${folder}` },
  });
  let shareHash = '';
  if (envelope('share create', shareCreate)) {
    const shareUrl = typeof shareCreate.json.data === 'string' ? shareCreate.json.data : '';
    shareHash = /\/s\/([^/?#]+)/.exec(shareUrl)?.[1] ?? '';
    check('share create: response is a share URL with a hashid', shareHash.length > 0, shareUrl.slice(0, 120));
  }
  if (shareHash) {
    const shareInfo = await req('GET', `/api/v4/share/info/${encodeURIComponent(shareHash)}`);
    if (envelope('share info (anonymous)', shareInfo)) {
      check(
        'share info: anonymous visitor sees the shared folder name, unlocked, not expired',
        shareInfo.json.data?.name === folder &&
          shareInfo.json.data?.unlocked === true &&
          shareInfo.json.data?.expired === false,
        JSON.stringify(shareInfo.json.data)?.slice(0, 160),
      );
    }
    const shareTree = await req(
      'GET',
      `/api/v4/file?uri=${encodeURIComponent(`cloudreve://${shareHash}@share`)}&page=0&page_size=50`,
    );
    if (envelope('share directory listing (anonymous)', shareTree, { needData: false })) {
      const objs = shareTree.json.data?.objects ?? shareTree.json.data?.files ?? [];
      check(
        'share directory listing: envelope carries an object list',
        Array.isArray(objs),
        JSON.stringify(shareTree.json.data)?.slice(0, 120),
      );
    }
    envelope(
      'share delete',
      await req('DELETE', `/api/v4/share/${encodeURIComponent(shareHash)}`, { token: adminToken }),
      { needData: false },
    );
    const shareClosed = await req('GET', `/api/v4/share/info/${encodeURIComponent(shareHash)}`);
    check(
      'share info after delete: rejected with a non-zero envelope',
      shareClosed.json !== null && shareClosed.json.code !== 0,
      `status=${shareClosed.status} body=${shareClosed.text.slice(0, 120)}`,
    );
  }
  envelope(
    'file/rename',
    await req('POST', '/api/v4/file/rename', {
      token: adminToken,
      body: { uri: `cloudreve://my/${folder}`, new_name: `${folder}-r` },
    }),
    { needData: false },
  );
  {
    const { r, objects } = await listMy();
    envelope('file list after rename', r, { needData: false });
    check(
      'file rename: old name gone, new name listed',
      !objects.some((o) => o?.name === folder) && objects.some((o) => o?.name === `${folder}-r`),
      JSON.stringify(objects).slice(0, 200),
    );
  }
  envelope(
    'file delete',
    await req('DELETE', '/api/v4/file', {
      token: adminToken,
      body: { uris: [`cloudreve://my/${folder}-r`] },
    }),
    { needData: false },
  );
  {
    const { r, objects } = await listMy();
    envelope('file list after delete', r, { needData: false });
    check('file delete: folder no longer listed', !objects.some((o) => o?.name === `${folder}-r`), JSON.stringify(objects).slice(0, 200));
  }

  // Recycle bin roundtrip: the deleted folder is listed under trash with a
  // trash path, restore brings it back to the personal space, then clean up.
  const trashList = await req(
    'GET',
    `/api/v4/file?uri=${encodeURIComponent('cloudreve://trash/')}&page=0&page_size=100`,
    { token: adminToken },
  );
  let trashItem = null;
  if (envelope('trash list', trashList)) {
    const objects = trashList.json.data?.objects ?? trashList.json.data?.files ?? [];
    trashItem =
      objects.find((o) => o?.name === `${folder}-r`) ??
      objects.find((o) => typeof o?.path === 'string' && o.path.startsWith('cloudreve://trash/')) ??
      null;
    check(
      'trash list: deleted folder appears with a trash path',
      Boolean(trashItem) &&
        typeof trashItem.path === 'string' &&
        trashItem.path.startsWith('cloudreve://trash/'),
      JSON.stringify(objects).slice(0, 200),
    );
  }
  if (trashItem?.path) {
    envelope(
      'file restore',
      await req('POST', '/api/v4/file/restore', { token: adminToken, body: { uris: [trashItem.path] } }),
      { needData: false },
    );
    const { r: afterRestore, objects: restored } = await listMy();
    envelope('file list after restore', afterRestore, { needData: false });
    check(
      'file restore: folder is back in the personal space',
      restored.some((o) => o?.name === `${folder}-r`),
      JSON.stringify(restored).slice(0, 200),
    );
    envelope(
      'file delete after restore',
      await req('DELETE', '/api/v4/file', {
        token: adminToken,
        body: { uris: [`cloudreve://my/${folder}-r`] },
      }),
      { needData: false },
    );
  }

  // WebDAV: create an account (server-generated password), PROPFIND the root
  // with Basic auth (username = account email, password = generated value),
  // MKCOL a collection, see it through the JSON API, DELETE it, drop the
  // account.
  const davCreate = await req('PUT', '/api/v4/devices/dav', {
    token: adminToken,
    body: { name: `sim-dav-${tag}`, uri: 'cloudreve://my' },
  });
  if (envelope('dav account create', davCreate)) {
    const davId = davCreate.json.data?.id;
    const davPassword = davCreate.json.data?.password;
    check(
      'dav account create: id and one-time password returned',
      typeof davId === 'string' &&
        davId.length > 0 &&
        typeof davPassword === 'string' &&
        davPassword.length > 0,
      JSON.stringify({ id: davId, passwordIssued: typeof davPassword === 'string' }),
    );
    if (typeof davId === 'string' && typeof davPassword === 'string') {
      const basic = `Basic ${Buffer.from(`${adminEmail}:${davPassword}`).toString('base64')}`;
      const propfind = await req('PROPFIND', '/dav/', { headers: { authorization: basic, depth: '1' } });
      check(
        'WebDAV PROPFIND: 207 multistatus for the authenticated account root',
        propfind.status === 207 && propfind.text.includes('multistatus'),
        `status=${propfind.status} body=${propfind.text.slice(0, 120)}`,
      );
      const davDir = `sim-dav-${tag}`;
      const mkcol = await req('MKCOL', `/dav/${davDir}/`, { headers: { authorization: basic } });
      check('WebDAV MKCOL: 201 created under the account root', mkcol.status === 201, `status=${mkcol.status}`);
      const afterDav = await listMy();
      check(
        'WebDAV MKCOL: folder visible through the JSON API',
        afterDav.objects.some((o) => o?.name === davDir),
        JSON.stringify(afterDav.objects).slice(0, 200),
      );
      const davDel = await req('DELETE', `/dav/${davDir}/`, { headers: { authorization: basic } });
      check('WebDAV DELETE: removing the collection answers 204', davDel.status === 204, `status=${davDel.status}`);
      envelope(
        'dav account delete',
        await req('DELETE', `/api/v4/devices/dav/${encodeURIComponent(davId)}`, { token: adminToken }),
        { needData: false },
      );
    }
  }

  // ---------- 4. settings, cache invalidation, registration ----------
  log('-- settings & cache invalidation --');
  const readSettings = () =>
    req('POST', '/api/v4/admin/settings', {
      token: adminToken,
      body: { keys: ['siteName', 'register_enabled'] },
    });

  const s0 = await readSettings();
  if (envelope('admin settings read', s0)) {
    check(
      'admin settings read: defaults populated',
      typeof s0.json.data?.siteName === 'string' &&
        s0.json.data.siteName.length > 0 &&
        typeof s0.json.data?.register_enabled === 'string',
      JSON.stringify(s0.json.data).slice(0, 140),
    );
  }

  const simTitle = `Sim Site ${tag}`;
  const patchTitle = await req('PATCH', '/api/v4/admin/settings', {
    token: adminToken,
    body: { settings: { siteName: simTitle } },
  });
  if (envelope('admin settings write', patchTitle, { needData: false })) {
    check('admin settings write: saved value echoed', patchTitle.json.data?.siteName === simTitle, JSON.stringify(patchTitle.json.data)?.slice(0, 120));
  }
  const s1 = await readSettings();
  if (envelope('admin settings read after write', s1)) {
    check(
      'settings cache invalidated immediately on write',
      s1.json.data?.siteName === simTitle,
      `got=${JSON.stringify(s1.json.data?.siteName)} expected=${JSON.stringify(simTitle)}`,
    );
  }

  envelope(
    'admin settings: enable registration',
    await req('PATCH', '/api/v4/admin/settings', {
      token: adminToken,
      body: { settings: { register_enabled: '1' } },
    }),
    { needData: false },
  );
  const s2 = await readSettings();
  check('admin settings: register_enabled=1 readable back', s2.json?.data?.register_enabled === '1', JSON.stringify(s2.json).slice(0, 160));

  const userEmail = `sim-${tag}@example.com`;
  const userPassword = 'Sim-User-Pass-1234';
  const reg = await req('POST', '/api/v4/user', { body: { email: userEmail, password: userPassword } });
  check(
    'register second user once registration is enabled',
    reg.json !== null && reg.json.code === 0,
    `status=${reg.status} body=${reg.text.slice(0, 160)}`,
  );

  const userLogin = await req('POST', '/api/v4/session/token', {
    body: { email: userEmail, password: userPassword },
  });
  let userToken = null;
  if (envelope('second user login', userLogin)) {
    userToken = userLogin.json.data?.token?.access_token ?? null;
    check(
      'second user login: token and identity',
      typeof userToken === 'string' && userToken.length > 0 && userLogin.json.data?.user?.email === userEmail,
      JSON.stringify(userLogin.json.data?.user)?.slice(0, 140),
    );
  }
  if (userToken) {
    const userMe = await req('GET', '/api/v4/user/me', { token: userToken });
    if (envelope('second user me', userMe)) {
      check(
        'second user me: authenticated, distinct from admin',
        userMe.json.data?.anonymous !== true &&
          typeof userMe.json.data?.id === 'string' &&
          userMe.json.data.id.length > 0 &&
          userMe.json.data.id !== login.json.data?.user?.id,
        JSON.stringify(userMe.json.data)?.slice(0, 140),
      );
    }
    const refreshToken = userLogin.json.data?.token?.refresh_token;
    const logout = await req('DELETE', '/api/v4/session/token', { body: { refresh_token: refreshToken } });
    envelope('second user logout', logout, { needData: false });
    const refresh = await req('POST', '/api/v4/session/token/refresh', { body: { refresh_token: refreshToken } });
    check(
      'logout: revoked refresh token rejected (session KV)',
      refresh.json !== null && refresh.json.code !== 0,
      `status=${refresh.status} body=${refresh.text.slice(0, 140)}`,
    );
    const meAfterLogout = await req('GET', '/api/v4/user/me', { token: userToken });
    check(
      'logout: revoked access token rejected immediately',
      meAfterLogout.status === 401 || (meAfterLogout.json !== null && meAfterLogout.json.code !== 0),
      `status=${meAfterLogout.status} body=${meAfterLogout.text.slice(0, 140)}`,
    );
  }

  // Password generation: changing the password must invalidate every
  // previously issued access token, not just refresh tokens.
  const beforePwChange = await req('POST', '/api/v4/session/token', {
    body: { email: userEmail, password: userPassword },
  });
  const pwToken = beforePwChange.json?.data?.token?.access_token ?? null;
  if (pwToken) {
    const changed = await req('PATCH', '/api/v4/user/setting', {
      token: pwToken,
      body: { current_password: userPassword, new_password: 'Sim-User-Pass-5678' },
    });
    envelope('password change', changed, { needData: false });
    const stale = await req('GET', '/api/v4/user/me', { token: pwToken });
    check(
      'password change: old access token rejected immediately',
      stale.status === 401 || (stale.json !== null && stale.json.code !== 0),
      `status=${stale.status} body=${stale.text.slice(0, 140)}`,
    );
    const newLogin = await req('POST', '/api/v4/session/token', {
      body: { email: userEmail, password: 'Sim-User-Pass-5678' },
    });
    check(
      'password change: new password logs in',
      newLogin.json !== null && newLogin.json.code === 0 && !!newLogin.json.data?.token?.access_token,
      `status=${newLogin.status} body=${newLogin.text.slice(0, 140)}`,
    );
  }

  // ---------- 5. diagnostics (asserted per platform by the caller) ----------
  log('-- diagnostics --');
  for (const [key, pathname] of [
    ['kv', '/api/v4/site/kv-status'],
    ['db', '/api/v4/site/db-status'],
    ['edgeCache', '/api/v4/site/edge-cache-status'],
  ]) {
    const r = await req('GET', pathname, { token: adminToken });
    if (envelope(`diagnostic ${pathname}`, r, { needData: false })) state.diag[key] = r.json.data;
  }

  return { results, state };
}
