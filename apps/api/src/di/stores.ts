import { readFileSync } from 'node:fs';
import {
  FilesystemPdfExtensionSource,
  FilesystemProjectFileStore,
  FilesystemYjsStateStore,
  HttpCollaborativeContentEditor,
  HttpGitWorkerClient,
  HttpStructuredCollaborativeEditor,
  Re2RegexEngine,
} from '@asciidocollab/infrastructure';
import type { HttpCollaborativeContentEditorConfig } from '@asciidocollab/infrastructure';
import type { getConfig } from '../config';
import type { FastifyInstance } from 'fastify';

/**
 * The collaboration server's address, shared secret and mTLS material, as every collab client of this
 * process uses them.
 *
 * @param appConfig - The application configuration.
 * @returns The client options; TLS only when all three files are configured.
 * @throws {Error} When a configured TLS file cannot be read.
 */
export function collabClientConfig(appConfig: ReturnType<typeof getConfig>): HttpCollaborativeContentEditorConfig {
  const editTls = appConfig.collab.editTls;
  const useEditMtls = Boolean(editTls.cert && editTls.key && editTls.ca);
  return {
    baseUrl: appConfig.collab.editUrl,
    ...(appConfig.collab.editSecret ? { secret: appConfig.collab.editSecret } : {}),
    ...(useEditMtls
      ? { tls: { cert: readFileSync(editTls.cert), key: readFileSync(editTls.key), ca: readFileSync(editTls.ca) } }
      : {}),
  };
}

/**
 * Instantiates the filesystem-backed storage adapters for project files and
 * Yjs collaborative state.
 *
 * @param appConfig - The application configuration providing the storage path.
 * @returns The stores container decorated onto the Fastify instance.
 */
export function createStores(
  appConfig: ReturnType<typeof getConfig>,
): FastifyInstance['stores'] {
  const storagePath = appConfig.storage.path;
  const collabConfig = collabClientConfig(appConfig);
  const workerTls = appConfig.git.workerTls;
  const useWorkerMtls = Boolean(workerTls.cert && workerTls.key && workerTls.ca);
  const gitWorkerClient = new HttpGitWorkerClient({
    baseUrl: appConfig.git.workerUrl,
    timeoutMs: appConfig.git.workerTimeoutMs,
    changeTimeoutMs: appConfig.git.workerChangeTimeoutMs,
    ...(appConfig.git.workerSecret ? { secret: appConfig.git.workerSecret } : {}),
    ...(useWorkerMtls
      ? { tls: { cert: readFileSync(workerTls.cert), key: readFileSync(workerTls.key), ca: readFileSync(workerTls.ca) } }
      : {}),
  });
  return {
    fileStore: new FilesystemProjectFileStore(storagePath),
    yjsStateStore: new FilesystemYjsStateStore(storagePath),
    collaborativeContentEditor: new HttpCollaborativeContentEditor(collabConfig),
    structuredCollaborativeEditor: new HttpStructuredCollaborativeEditor(collabConfig),
    regexEngine: new Re2RegexEngine(),
    gitWorkerClient,
    // The ONLY route to the administrator's extension drop folder. Its bounds come from config, so
    // no call site can decide for itself how much work a catalogue read may cost.
    pdfExtensionSource: new FilesystemPdfExtensionSource({
      path: appConfig.project.pdfExtensions.path,
      maxExtensions: appConfig.project.pdfExtensions.maxExtensions,
      maxSourceBytes: appConfig.project.pdfExtensions.maxSourceBytes,
      scanCacheTtl: appConfig.project.pdfExtensions.scanCacheTtl,
    }),
  };
}
