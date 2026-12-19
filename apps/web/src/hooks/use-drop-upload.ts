'use client';
import { useState, useCallback } from 'react';
import { unreferenceableNameReason } from '@asciidocollab/asciidoc-core';
import { walkEntries } from '../lib/fs-entry-walker';
import { uploadAsset } from '../lib/api/assets';
import { createFolder, FileTreeApiError } from '../lib/api/file-tree';
import { isRefusedDuringGit, REFUSED_DURING_GIT_MESSAGE } from '../lib/git/refused-during-git';

/** Status of a single upload item in the progress panel. */
export type UploadItemStatus = 'pending' | 'uploading' | 'done' | 'error';

/** Tracks progress of a single file being uploaded as part of a drop operation. */
export interface UploadProgress {
  /** Unique identifier for this upload item. */
  id: string;
  /** Display name of the file being uploaded. */
  name: string;
  /** Relative path of the file within the dropped directory structure. */
  relativePath: string;
  /** Current upload status. */
  status: UploadItemStatus;
  /** Error message if status is 'error'. */
  errorMessage?: string;
  /**
   * Why no document can refer to the uploaded file by its path, when that is so; the upload still
   * goes ahead, as creating or renaming a file with such a name does.
   */
  referenceNote?: string;
}

function uploadFailureMessage(error: unknown): string {
  if (isRefusedDuringGit(error)) return REFUSED_DURING_GIT_MESSAGE;
  return error instanceof Error ? error.message : 'Upload failed';
}

/** React hook that handles drag-and-drop file uploads into a project folder. */
export function useDropUpload(targetFolderId: string, projectId: string, onComplete?: () => void) {
  const [progress, setProgress] = useState<UploadProgress[]>([]);

  const updateItem = useCallback((id: string, update: Partial<UploadProgress>) => {
    setProgress((previous) => previous.map((item) => (item.id === id ? { ...item, ...update } : item)));
  }, []);

  const uploadEntries = useCallback(async (entries: Array<{ file: File; relativePath: string }>) => {
    if (entries.length === 0) return;

    const initialProgress: UploadProgress[] = entries.map((entry) => {
      // The folders a dropped directory brings are part of every reference to the file, so the whole
      // path is checked, not only the file's name.
      const reason = unreferenceableNameReason(entry.relativePath);
      return {
        id: crypto.randomUUID(),
        name: entry.file.name,
        relativePath: entry.relativePath,
        status: 'pending',
        ...(reason !== null && { referenceNote: `Documents will not be able to refer to it: ${reason}.` }),
      };
    });
    setProgress(initialProgress);

    // Create all intermediate folders depth-first before uploading files
    const folderCache = new Map<string, string>([['', targetFolderId]]);

    const getOrCreateFolder = async (folderPath: string): Promise<string> => {
      if (folderCache.has(folderPath)) return folderCache.get(folderPath)!;

      const parts = folderPath.split('/');
      const name = parts.at(-1) ?? folderPath;
      const parentPath = parts.slice(0, -1).join('/');
      const parentId = await getOrCreateFolder(parentPath);

      try {
        const result = await createFolder(projectId, parentId, name);
        folderCache.set(folderPath, result.fileNodeId);
        return result.fileNodeId;
      } catch (error) {
        if (error instanceof FileTreeApiError && error.status === 409 && !isRefusedDuringGit(error)) {
          const resolvedId = error.existingFileNodeId ?? parentId;
          folderCache.set(folderPath, resolvedId);
          return resolvedId;
        }
        throw error;
      }
    };

    // Pre-create all folder paths
    const folderPaths = new Set<string>();
    for (const { relativePath } of entries) {
      const parts = relativePath.split('/');
      for (let index = 1; index < parts.length; index++) {
        folderPaths.add(parts.slice(0, index).join('/'));
      }
    }
    try {
      for (const folderPath of [...folderPaths].toSorted()) {
        await getOrCreateFolder(folderPath);
      }
    } catch (error) {
      // Without its folders nothing can be uploaded to the right place.
      const errorMessage = uploadFailureMessage(error);
      setProgress((previous) => previous.map((item) => ({ ...item, status: 'error', errorMessage })));
      throw error;
    }

    // Upload files
    for (const [index, { file, relativePath }] of entries.entries()) {
      const item = initialProgress[index];
      updateItem(item.id, { status: 'uploading' });

      const parts = relativePath.split('/');
      const parentPath = parts.slice(0, -1).join('/');
      const parentId = folderCache.get(parentPath) ?? targetFolderId;

      try {
        await uploadAsset(projectId, parentId, file);
        updateItem(item.id, { status: 'done' });
      } catch (error) {
        updateItem(item.id, { status: 'error', errorMessage: uploadFailureMessage(error) });
      }
    }

    onComplete?.();
  }, [targetFolderId, projectId, updateItem, onComplete]);

  /** Handles a drag-and-drop of OS files/folders (preserves nested directory structure). */
  const onDrop = useCallback(async (items: DataTransferItemList) => {
    const entries: Array<{ file: File; relativePath: string }> = [];
    for await (const entry of walkEntries(items)) {
      entries.push(entry);
    }
    await uploadEntries(entries);
  }, [uploadEntries]);

  /**
   * Handles files chosen from a `<input type="file">`. A directory picker
   * (`webkitdirectory`) sets `webkitRelativePath` on each file, which preserves the folder
   * structure; a plain multi-file picker leaves it empty, so files land directly in the target.
   */
  const onFiles = useCallback((files: FileList | File[]) => {
    const entries = [...files].map((file) => ({
      file,
      relativePath: file.webkitRelativePath || file.name,
    }));
    return uploadEntries(entries);
  }, [uploadEntries]);

  const clearProgress = useCallback(() => {
    setProgress([]);
  }, []);

  return { onDrop, onFiles, progress, clearProgress };
}
