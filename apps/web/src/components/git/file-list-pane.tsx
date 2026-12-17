'use client';

/**
 * The shared {@link FileList} for a dialog whose body does not scroll (`AppDialog` with `body="fill"`):
 * a box that asks for the room its rows need, gives some up when the dialog is full, and scrolls on
 * its own from there. Several of them, or one next to a commit list, share whatever height there is.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { FILE_ROW_HEIGHT, FileList, type FileListProperties } from './file-list';
import type { FileListEntry } from './pending-changes-model';

/** The most room a pane asks for, in px, unless the caller asks otherwise. */
const DEFAULT_MAX_HEIGHT = 480;
/** How many rows stay in view however little room there is. */
const MINIMUM_ROWS = 4;
/** The pane's own top and bottom border, in px. */
const BORDERS = 2;

/** Everything a {@link FileList} takes, and how tall the pane may get. */
export interface FileListPaneProperties<Entry extends FileListEntry>
  extends FileListProperties<Entry> {
  /** The most room to ask for, in px; the rest scrolls. */
  maxHeight?: number;
}

/**
 * A file list that is exactly as tall as its rows until the dialog runs out of room.
 *
 * @param props - The list's own props and an optional cap.
 * @returns The bordered box with the list in it.
 */
export function FileListPane<Entry extends FileListEntry>({
  maxHeight = DEFAULT_MAX_HEIGHT,
  ...list
}: FileListPaneProperties<Entry>) {
  const pane = useRef<HTMLDivElement | null>(null);
  const [contentHeight, setContentHeight] = useState(list.entries.length * FILE_ROW_HEIGHT);

  // Only the list knows how many rows it shows (a tree adds folders, collapsing hides rows), so the
  // height comes from its content box. That box never depends on the pane's height, so this settles.
  useLayoutEffect(() => {
    const content = pane.current?.querySelector('[role="tree"] > div');
    if (!(content instanceof HTMLElement)) return;
    const measure = () => {
      if (content.offsetHeight > 0) setContentHeight(content.offsetHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={pane}
      data-file-list-pane=""
      className="relative shrink overflow-hidden rounded-md border border-input"
      style={{
        flexBasis: Math.min(contentHeight + BORDERS, maxHeight),
        minHeight: Math.min(contentHeight, MINIMUM_ROWS * FILE_ROW_HEIGHT) + BORDERS,
      }}
    >
      {/* Taken out of the flow: the list measures this box, and must not be what makes it grow. */}
      <div className="absolute inset-0">
        <FileList {...list} />
      </div>
    </div>
  );
}
