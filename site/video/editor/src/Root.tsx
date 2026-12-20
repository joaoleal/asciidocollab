import React from "react";
import { CalculateMetadataFunction, Composition, staticFile } from "remotion";
import { Clip, type ClipProps } from "./Clip";
import type { ClipTimeline } from "./timeline";

const FPS = 30;
const CLIPS = ["hero", "writing", "collaboration", "review", "pdf", "git"];

/** Reads the clip's recorded timeline and sizes the composition to it. */
const calculateMetadata: CalculateMetadataFunction<ClipProps> = async ({ props, compositionId }) => {
  const response = await fetch(staticFile(`${compositionId}/timeline.json`));
  if (!response.ok) return { durationInFrames: FPS, props };
  const timeline: ClipTimeline = await response.json();
  return { durationInFrames: Math.ceil((timeline.durationMs / 1000) * FPS), props: { ...props, timeline } };
};

/** One composition per website clip, each fed by its own recording. */
export const RemotionRoot: React.FC = () => (
  <>
    {CLIPS.map((clip) => (
      <Composition
        key={clip}
        id={clip}
        component={Clip}
        durationInFrames={FPS}
        fps={FPS}
        width={1280}
        height={800}
        defaultProps={{ timeline: null }}
        calculateMetadata={calculateMetadata}
      />
    ))}
  </>
);
