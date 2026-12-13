/**
 * edge 补丁：OBS（华为云）直传完成回调（上游 frontend PR #344，尚未合并）。
 *
 * 官方前端 OBS 驱动的 afterUpload 只调 obsFinishUpload（CompleteMultipartUpload），
 * **不调用** `/callback/obs/:sessionID/:key` —— 占位实体永远不会转正，文件
 * 在网盘里不可见、容量不记账，上传等于白做。S3/OSS/COS 驱动都有第二步
 * `s3LikeUploadCallback`，唯独 OBS 漏了（上游 #344 修的就是这一行）。
 *
 * 本补丁与 s3.ts 完全同构：finish 后追加 `s3LikeUploadCallback(..., PolicyType.obs)`，
 * 打到后端已实现的 `GET /callback/obs/:sessionID/:key`（routes/callback.ts）。
 * 上游合并 #344 后以官方为准，删除本补丁即可。
 *
 * 契约测试：test/obs-callback-contract.mjs（补丁在构建链 + 回调语义）。
 */
import Chunk, { ChunkInfo } from "./chunk";
import { obsFinishUpload, s3LikeUploadCallback, s3LikeUploadChunk } from "../api";
import { Status } from "./base";
import { PolicyType } from "../../../../api/explorer.ts";

export default class OBS extends Chunk {
  protected async uploadChunk(chunkInfo: ChunkInfo) {
    const etag = await s3LikeUploadChunk(
      this.task.session?.upload_urls[chunkInfo.index]!,
      chunkInfo,
      (p) => {
        this.updateChunkProgress(p.loaded, chunkInfo.index);
      },
      this.cancelToken.token,
    );

    this.task.chunkProgress[chunkInfo.index].etag = etag;
  }

  protected async afterUpload(): Promise<any> {
    this.logger.info(`Finishing multipart upload...`);
    this.transit(Status.finishing);
    await obsFinishUpload(this.task.session!.completeURL, this.task.chunkProgress, this.cancelToken.token);

    this.logger.info(`Sending OBS upload callback...`);
    return s3LikeUploadCallback(this.task.session!.session_id, this.task.session!.callback_secret, PolicyType.obs);
  }
}
