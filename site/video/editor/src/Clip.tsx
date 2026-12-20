import { Audio, Video } from "@remotion/media";
import React from "react";
import {
  AbsoluteFill,
  Easing,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { Actor, ClipTimeline, Focus, PointerTrack, Step } from "./timeline";
import { PAGE } from "./timeline";

/** Props of one finished clip: its recorded timeline. */
export interface ClipProps extends Record<string, unknown> {
  timeline: ClipTimeline | null;
}

const BACKGROUND = "#0a1519";
const ACCENT = "#45c3d3";
const MAX_ZOOM = 1.7;
const ZOOM_MS = 700;

const ms = (frame: number, fps: number) => (frame / fps) * 1000;

/** The step whose span holds time `t`, or the last one. */
function stepAt(steps: Step[], t: number): Step | undefined {
  return steps.find((step) => t >= step.startMs && t < step.endMs) ?? steps[steps.length - 1];
}

/** Camera scale and centre for an actor at time `t`, eased in and out of each focus region. */
function camera(focus: Focus[], actor: string, t: number) {
  let scale = 1;
  let cx = PAGE.width / 2;
  let cy = PAGE.height / 2;
  for (const region of focus) {
    if (region.actor !== actor) continue;
    const amount = interpolate(
      t,
      [region.from - ZOOM_MS, region.from, region.until, region.until + ZOOM_MS],
      [0, 1, 1, 0],
      { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.bezier(0.45, 0, 0.2, 1) },
    );
    if (amount <= 0) continue;
    const target = Math.min(MAX_ZOOM, PAGE.width / (region.width * 1.5), PAGE.height / (region.height * 1.5));
    const targetScale = Math.max(1, target);
    scale = 1 + (targetScale - 1) * amount;
    const half = { w: PAGE.width / 2 / targetScale, h: PAGE.height / 2 / targetScale };
    const fx = Math.min(Math.max(region.x + region.width / 2, half.w), PAGE.width - half.w);
    const fy = Math.min(Math.max(region.y + region.height / 2, half.h), PAGE.height - half.h);
    cx = PAGE.width / 2 + (fx - PAGE.width / 2) * amount;
    cy = PAGE.height / 2 + (fy - PAGE.height / 2) * amount;
  }
  return { scale, cx, cy };
}

/** Pointer position at time `t`, interpolated between recorded samples. */
function pointerAt(track: PointerTrack | undefined, t: number) {
  if (!track || track.samples.length === 0) return null;
  const samples = track.samples;
  if (t <= samples[0].t) return samples[0];
  for (let index = 1; index < samples.length; index++) {
    const next = samples[index];
    if (t <= next.t) {
      const previous = samples[index - 1];
      const span = next.t - previous.t || 1;
      const k = (t - previous.t) / span;
      return { t, x: previous.x + (next.x - previous.x) * k, y: previous.y + (next.y - previous.y) * k };
    }
  }
  return samples[samples.length - 1];
}

/** The arrow pointer, drawn crisply on top of the footage. */
const Pointer: React.FC<{ track: PointerTrack | undefined; t: number }> = ({ track, t }) => {
  const position = pointerAt(track, t);
  if (!position) return null;
  const ripples = (track?.clicks ?? []).filter((click) => t >= click.t && t < click.t + 600);
  return (
    <>
      {ripples.map((click) => {
        const k = (t - click.t) / 600;
        return (
          <div
            key={click.t}
            style={{
              position: "absolute",
              left: click.x - 22,
              top: click.y - 22,
              width: 44,
              height: 44,
              borderRadius: "50%",
              border: `3px solid ${ACCENT}`,
              opacity: 1 - k,
              scale: String(0.4 + k * 0.9),
            }}
          />
        );
      })}
      <svg
        width={26}
        height={26}
        viewBox="0 0 24 24"
        style={{ position: "absolute", left: position.x - 3, top: position.y - 2, filter: "drop-shadow(0 2px 3px rgb(0 0 0 / 45%))" }}
      >
        <path d="M4 2 L4 19 L8.5 14.8 L11.6 21.5 L14.3 20.3 L11.3 13.8 L17.5 13.8 Z" fill="#fff" stroke="#111" strokeWidth={1.4} strokeLinejoin="round" />
      </svg>
    </>
  );
};

/** One actor's window: footage, pointer and camera, sized to `width`×`height`. */
const Window: React.FC<{
  timeline: ClipTimeline;
  actor: Actor;
  t: number;
  width: number;
  height: number;
  zoom: boolean;
}> = ({ timeline, actor, t, width, height, zoom }) => {
  const { fps } = useVideoConfig();
  const view = zoom ? camera(timeline.focus, actor.name, t) : { scale: 1, cx: PAGE.width / 2, cy: PAGE.height / 2 };
  const fit = width / PAGE.width;
  return (
    <div style={{ position: "relative", width, height, overflow: "hidden", borderRadius: zoom ? 0 : 10 }}>
      <div
        style={{
          position: "absolute",
          width: PAGE.width,
          height: PAGE.height,
          transformOrigin: "0 0",
          transform: `scale(${fit}) translate(${PAGE.width / 2}px, ${PAGE.height / 2}px) scale(${view.scale}) translate(${-view.cx}px, ${-view.cy}px)`,
        }}
      >
        <Video
          src={staticFile(`${timeline.clip}/${actor.video}`)}
          trimBefore={Math.round((actor.trimMs / 1000) * fps)}
          muted
          style={{ position: "absolute", width: PAGE.width, height: PAGE.height }}
        />
        <Pointer track={timeline.pointers.find((track) => track.actor === actor.name)} t={t} />
      </div>
    </div>
  );
};

/** The lower-third caption for the current step, faded in and out. */
const Caption: React.FC<{ step: Step | undefined; t: number }> = ({ step, t }) => {
  if (!step || !step.caption) return null;
  const opacity = interpolate(t, [step.startMs, step.startMs + 300, step.endMs - 300, step.endMs], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: 18, display: "flex", justifyContent: "center", opacity }}>
      <div
        style={{
          background: "rgb(10 21 25 / 88%)",
          color: "#eaf6f7",
          fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
          fontSize: 24,
          fontWeight: 600,
          padding: "9px 20px",
          borderRadius: 12,
          borderLeft: `5px solid ${ACCENT}`,
        }}
      >
        {step.caption}
      </div>
    </div>
  );
};

/** A finished clip: footage laid out per step, camera moves, pointer, captions, narration and music. */
export const Clip: React.FC<ClipProps> = ({ timeline }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  if (!timeline) return <AbsoluteFill style={{ background: BACKGROUND }} />;
  const t = ms(frame, fps);
  const step = stepAt(timeline.steps, t);
  const layout = step?.layout ?? { kind: "single" as const, actor: timeline.actors[0].name };
  const actorByName = (name: string) => timeline.actors.find((actor) => actor.name === name) ?? timeline.actors[0];
  const narrated = timeline.steps.filter((candidate) => candidate.audio);
  const fadeIn = interpolate(frame, [0, 0.6 * fps], [0, 1], { extrapolateRight: "clamp" });
  const fadeOut = interpolate(frame, [durationInFrames - 0.8 * fps, durationInFrames], [1, 0], { extrapolateLeft: "clamp" });

  return (
    <AbsoluteFill style={{ background: BACKGROUND }}>
      <AbsoluteFill style={{ opacity: Math.min(fadeIn, fadeOut) }}>
        {layout.kind === "single" ? (
          <Window timeline={timeline} actor={actorByName(layout.actor)} t={t} width={PAGE.width} height={PAGE.height} zoom />
        ) : (
          <AbsoluteFill style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 16, padding: 16 }}>
            {layout.actors.map((name) => (
              <div key={name} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <Window timeline={timeline} actor={actorByName(name)} t={t} width={616} height={385} zoom={false} />
                <div style={{ color: "#9fb8bd", fontFamily: "'IBM Plex Sans', system-ui, sans-serif", fontSize: 22, textAlign: "center" }}>{name}</div>
              </div>
            ))}
          </AbsoluteFill>
        )}
        <Caption step={step} t={t} />
      </AbsoluteFill>
      {narrated.map((item) => (
        <Sequence key={item.id} from={Math.round((item.startMs / 1000) * fps)} layout="none">
          <Audio src={staticFile(item.audio ?? "")} />
        </Sequence>
      ))}
      <Audio
        src={staticFile("music.mp3")}
        volume={(f) => {
          const at = ms(f, fps);
          const speaking = narrated.some((item) => at >= item.startMs - 200 && at < item.startMs + (item.endMs - item.startMs) * 0.85);
          const base = speaking ? 0.06 : 0.12;
          return base * interpolate(f, [0, fps, durationInFrames - 1.5 * fps, durationInFrames], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
        }}
      />
    </AbsoluteFill>
  );
};
