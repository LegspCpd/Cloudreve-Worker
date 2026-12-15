/**
 * WebDAV 协议层测试用的**内存假文件系统**。
 *
 * 只在 `scripts/test-dav-protocol.mjs` 里通过 esbuild 的模块替换挂上去，
 * 不参与生产构建（生产用的是 `src/services/fs.ts`）。
 *
 * 存在的理由：WebDAV 的坑几乎全在 HTTP 契约上（状态码、`<D:href>` 形状、
 * 缺 Content-Length、覆盖判定），这些不依赖真实数据库就能验；而真库在
 * 新加坡，跑一次端到端太慢也没凭据。
 */
import { AppError, CodeFileNotFound, CodeObjectExist, CodeParentNotExist } from '../../src/lib/errors';
import { FileType } from '../../src/lib/boolset';

export interface FakeNode {
  id: number;
  name: string;
  type: number;
  size: number;
  primary_entity: number | null;
  /** 父目录 id；根与回收站项为 null（与真实 schema 一致） */
  file_children: number | null;
  updated_at: Date;
  owner_id: number;
  content: Uint8Array | null;
}

const nodes = new Map<string, FakeNode>();
let nextId = 1;

const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

export function resetStore(): void {
  nodes.clear();
  nextId = 1;
  nodes.set('/', {
    id: 0,
    name: '',
    type: FileType.Folder,
    size: 0,
    primary_entity: null,
    file_children: null,
    updated_at: FIXED_DATE,
    owner_id: 1,
    content: null,
  });
}

resetStore();

export function byPath(path: string): FakeNode | null {
  return nodes.get(path) ?? null;
}

export function contentOf(path: string): Uint8Array | null {
  return nodes.get(path)?.content ?? null;
}

/** 按 `primary_entity` 找内容 —— 假驱动用它把 entity.source 映射回字节。 */
export function contentByEntityId(entityId: number): Uint8Array | null {
  for (const n of nodes.values()) {
    if (n.primary_entity === entityId) return n.content;
  }
  return null;
}

export function allPaths(): string[] {
  return [...nodes.keys()].sort();
}

function parentOf(path: string): string {
  if (path === '/') return '/';
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '/' : path.slice(0, idx);
}

function joinPath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

function childrenOf(dir: string): Array<[string, FakeNode]> {
  const out: Array<[string, FakeNode]> = [];
  for (const [p, n] of nodes) {
    if (p === '/') continue;
    if (parentOf(p) === dir) out.push([p, n]);
  }
  return out.sort((a, b) => a[1].name.localeCompare(b[1].name));
}

function insert(path: string, kind: 'file' | 'folder', size = 0, content: Uint8Array | null = null): FakeNode {
  const parent = nodes.get(parentOf(path));
  const node: FakeNode = {
    id: nextId++,
    name: path === '/' ? '' : path.slice(path.lastIndexOf('/') + 1),
    type: kind === 'folder' ? FileType.Folder : FileType.File,
    size,
    primary_entity: kind === 'folder' ? null : nextId + 1000,
    file_children: parent ? parent.id : null,
    updated_at: FIXED_DATE,
    owner_id: 1,
    content,
  };
  nodes.set(path, node);
  return node;
}

/** 测试里造数据用。 */
export function seedFile(path: string, content = ''): FakeNode {
  return insert(path, 'file', content.length, new Uint8Array([...Buffer.from(content)]));
}

export function seedFolder(path: string): FakeNode {
  return insert(path, 'folder');
}

function removeTree(path: string): void {
  for (const key of [...nodes.keys()]) {
    if (key === path || key.startsWith(`${path}/`)) nodes.delete(key);
  }
}

/**
 * R3：真实 `fs.resolve` 走已解码的 `uri.elements` 逐级 walk；fixture 此前按
 * `uri.path`（**百分号编码后**的）做键，而 Map 的键是解码路径 —— 账号根含
 * 中文/空格时永远 404，`windows-dav-contract` / `test-dav-protocol` 因此
 * 测不到 P0-2 的核心场景。统一改用 elements；纯 `{path}` 桩走解码兜底。
 */
export function keyOf(uri: { path?: string; elements?: string[] }): string {
  if (Array.isArray(uri.elements)) return `/${uri.elements.join('/')}`;
  const raw = uri.path ?? '/';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export class FileSystemService {
  constructor(public readonly ctx: unknown) {}

  isRootFolder(file: FakeNode): boolean {
    return file.file_children === null && file.name === '';
  }

  async resolve(uri: { path?: string; elements?: string[] }): Promise<FakeNode | null> {
    return byPath(keyOf(uri));
  }

  async mustResolve(uri: { path?: string; elements?: string[] }): Promise<FakeNode> {
    const hit = byPath(keyOf(uri));
    if (!hit) throw new AppError(CodeFileNotFound, 'File not found');
    return hit;
  }

  async list(uri: { path?: string; elements?: string[] }): Promise<{ files: FakeNode[] }> {
    return { files: childrenOf(keyOf(uri)).map(([, n]) => n) };
  }

  async create(
    uri: { path?: string; elements?: string[] },
    kind: 'file' | 'folder',
    opts: { errOnConflict?: boolean } = {},
  ): Promise<FakeNode> {
    const path = keyOf(uri);
    if (byPath(path)) {
      if (opts.errOnConflict) throw new AppError(CodeObjectExist, 'Object existed');
      return byPath(path)!;
    }
    const parent = byPath(parentOf(path));
    if (!parent || parent.type !== FileType.Folder) {
      throw new AppError(CodeParentNotExist, 'Parent folder not found');
    }
    return insert(path, kind);
  }

  async delete(uris: Array<{ path?: string; elements?: string[] }>): Promise<void> {
    for (const uri of uris) {
      const path = keyOf(uri);
      if (!byPath(path)) throw new AppError(CodeFileNotFound, 'File not found');
      removeTree(path);
    }
  }

  async rename(uri: { path?: string; elements?: string[] }, newName: string): Promise<void> {
    const path = keyOf(uri);
    const node = byPath(path);
    if (!node) throw new AppError(CodeFileNotFound, 'File not found');
    const dst = joinPath(parentOf(path), newName);
    if (dst !== path && byPath(dst)) throw new AppError(CodeObjectExist, 'Object existed');
    removeTree(path);
    insert(dst, node.type === FileType.Folder ? 'folder' : 'file', node.size, node.content);
    nodes.get(dst)!.updated_at = node.updated_at;
  }

  async replaceDavFile(src: FakeNode, dst: FakeNode, copy: boolean): Promise<void> {
    const paths = [...nodes.entries()];
    const from = paths.find(([, n]) => n.id === src.id)?.[0];
    const to = paths.find(([, n]) => n.id === dst.id)?.[0];
    if (!from || !to || from === to) throw new AppError(CodeObjectExist, 'Object changed');
    removeTree(to);
    insert(to, 'file', src.size, src.content);
    if (!copy) removeTree(from);
  }

  async moveOrCopy(
    uris: Array<{ path?: string; elements?: string[] }>,
    targetParent: { path?: string; elements?: string[] },
    copy: boolean,
    destName?: string,
  ): Promise<void> {
    const parentPath = keyOf(targetParent);
    for (const uri of uris) {
      const path = keyOf(uri);
      const node = byPath(path);
      if (!node) throw new AppError(CodeFileNotFound, 'File not found');
      const dst = joinPath(parentPath, destName ?? node.name);
      if (byPath(dst)) throw new AppError(CodeObjectExist, 'Object existed');
      insert(dst, node.type === FileType.Folder ? 'folder' : 'file', node.size, node.content);
      if (!copy) removeTree(path);
    }
  }
}

export class UploadService {
  constructor(
    public readonly ctx: unknown,
    public readonly fs: unknown,
  ) {}

  async overwriteContent(
    uri: { path?: string; elements?: string[] },
    body: ReadableStream,
    length: number,
    _contentType: string,
  ): Promise<void> {
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    if (bytes.length !== length) {
      throw new AppError(CodeFileNotFound, `stream length ${bytes.length} != declared ${length}`);
    }
    const path = keyOf(uri);
    let node = byPath(path);
    if (!node) {
      const parent = byPath(parentOf(path));
      if (!parent) throw new AppError(CodeParentNotExist, 'Parent folder not found');
      node = insert(path, 'file');
    }
    node.content = bytes;
    node.size = bytes.length;
    node.updated_at = new Date();
  }
}
