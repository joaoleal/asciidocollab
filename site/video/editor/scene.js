// Draws one frame of a clip for a time in seconds. HyperFrames calls it on every seek, in the preview
// and in the render, so every value here is a function of `t` and the clip's data alone: no clock,
// no state carried between frames, no randomness.
//
// It is inlined into each clip's index.html by build.mjs, beside a JSON copy of the clip's timeline.
// The root is marked data-no-timeline: there is no GSAP timeline to register, because this listener
// is the whole animation. Element ids are built by concatenation, not template literals, which the
// HyperFrames bundler cannot parse inside a selector.

(() => {
  const { page: PAGE, canvas: CANVAS, timeline } = JSON.parse(document.getElementById('clip-data').textContent);
  const MAX_ZOOM = 1.7;
  const ZOOM_S = 0.7;
  const LAYOUT_S = 0.6;
  const CAPTION_FADE_S = 0.3;
  const RIPPLE_S = 0.6;
  const SPLIT = { width: 924, gap: 36, top: 50 };
  const WHOLE_PAGE = { x: 0, y: 0, width: PAGE.width, height: PAGE.height };
  const total = timeline.durationMs / 1000;

  const slug = (name) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const mix = (a, b, k) => a + (b - a) * k;

  /** CSS `cubic-bezier(x1, y1, x2, y2)` as a function of progress, solved by bisection. */
  const bezier = (x1, y1, x2, y2) => (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
    let low = 0;
    let high = 1;
    for (let index = 0; index < 30; index++) {
      const middle = (low + high) / 2;
      if (at(x1, x2, middle) < x) low = middle;
      else high = middle;
    }
    return at(y1, y2, (low + high) / 2);
  };
  const ease = bezier(0.45, 0, 0.2, 1);

  const actors = timeline.actors.map((actor) => {
    const id = slug(actor.name);
    const track = timeline.pointers.find((candidate) => candidate.actor === actor.name);
    return {
      name: actor.name,
      win: document.getElementById('win-' + id),
      glass: document.getElementById('glass-' + id),
      stage: document.getElementById('stage-' + id),
      pointer: document.getElementById('pointer-' + id),
      label: document.getElementById('name-' + id),
      samples: track?.samples ?? [],
      clicks: (track?.clicks ?? []).map((click, index) => ({ ...click, element: document.getElementById('ripple-' + id + '-' + index) })),
    };
  });
  const captions = timeline.steps
    .filter((step) => step.caption)
    .map((step) => ({ step, text: document.getElementById('caption-' + step.id) }));
  const frame = document.getElementById('frame');

  /** Where each actor's window sits in a layout: a rectangle on the canvas and an opacity. */
  function placement(layout) {
    const places = new Map();
    if (layout.kind === 'single') {
      for (const actor of actors) {
        places.set(actor.name, { x: 0, y: 0, width: CANVAS.width, height: CANVAS.height, opacity: actor.name === layout.actor ? 1 : 0, radius: 0, named: 0 });
      }
      return places;
    }
    const width = SPLIT.width;
    const view = layout.view ?? WHOLE_PAGE;
    const height = (width * view.height) / view.width;
    const left = (CANVAS.width - (2 * width + SPLIT.gap)) / 2;
    const top = layout.view ? SPLIT.top : (CANVAS.height - height - 70) / 2;
    for (const actor of actors) {
      const index = layout.actors.indexOf(actor.name);
      places.set(
        actor.name,
        index === -1
          ? { x: CANVAS.width / 2 - width / 2, y: top, width, height, opacity: 0, radius: 12, named: 0 }
          : { x: left + index * (width + SPLIT.gap), y: top, width, height, opacity: 1, radius: 12, named: 1 },
      );
    }
    return places;
  }

  /**
   * The step showing at `ms`, and the one before it. Between two steps (a cut, a refresh) the step that
   * just ended stays on screen.
   */
  function stepsAround(ms) {
    const steps = timeline.steps;
    const index = Math.max(0, steps.findLastIndex((step) => step.startMs <= ms));
    return { current: steps[index], previous: steps[Math.max(0, index - 1)] };
  }

  /** The camera over one actor's page: a zoom and the point it centres on, in page pixels. */
  function camera(name, ms) {
    let scale = 1;
    let cx = PAGE.width / 2;
    let cy = PAGE.height / 2;
    for (const region of timeline.focus) {
      if (region.actor !== name) continue;
      const zoomMs = ZOOM_S * 1000;
      let amount = 0;
      if (ms >= region.from - zoomMs && ms < region.from) amount = ease((ms - (region.from - zoomMs)) / zoomMs);
      else if (ms >= region.from && ms <= region.until) amount = 1;
      else if (ms > region.until && ms < region.until + zoomMs) amount = 1 - ease((ms - region.until) / zoomMs);
      if (amount <= 0) continue;
      const target = Math.max(1, Math.min(MAX_ZOOM, PAGE.width / (region.width * 1.5), PAGE.height / (region.height * 1.5)));
      const halfWidth = PAGE.width / 2 / target;
      const halfHeight = PAGE.height / 2 / target;
      const fx = clamp(region.x + region.width / 2, halfWidth, PAGE.width - halfWidth);
      const fy = clamp(region.y + region.height / 2, halfHeight, PAGE.height - halfHeight);
      scale = 1 + (target - 1) * amount;
      cx = mix(PAGE.width / 2, fx, amount);
      cy = mix(PAGE.height / 2, fy, amount);
    }
    return { scale, cx, cy };
  }

  /** What a layout shows of an actor's page: the scale on the canvas, and the page point at the window's centre. */
  function shot(layout, place, name, ms) {
    if (layout.kind === 'single') {
      const { scale, cx, cy } = camera(name, ms);
      return { scale: (place.width / PAGE.width) * scale, cx, cy };
    }
    const view = layout.view ?? WHOLE_PAGE;
    return { scale: place.width / view.width, cx: view.x + view.width / 2, cy: view.y + view.height / 2 };
  }

  /** The pointer's position at `ms`, interpolated between the recorded samples. */
  function pointerAt(samples, ms) {
    if (samples.length === 0) return null;
    if (ms <= samples[0].t) return samples[0];
    for (let index = 1; index < samples.length; index++) {
      const next = samples[index];
      if (ms <= next.t) {
        const previous = samples[index - 1];
        const k = (ms - previous.t) / (next.t - previous.t || 1);
        return { x: mix(previous.x, next.x, k), y: mix(previous.y, next.y, k) };
      }
    }
    return samples[samples.length - 1];
  }

  function renderAt(t) {
    const ms = t * 1000;
    const { current, previous } = stepsAround(ms);
    const into = clamp((ms - current.startMs) / (LAYOUT_S * 1000), 0, 1);
    const k = previous === current ? 1 : ease(into);
    const from = placement(previous.layout);
    const to = placement(current.layout);

    for (const actor of actors) {
      const a = from.get(actor.name);
      const b = to.get(actor.name);
      const box = { x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), width: mix(a.width, b.width, k), height: mix(a.height, b.height, k) };
      actor.win.style.transform = `translate(${box.x}px, ${box.y}px)`;
      actor.win.style.width = `${box.width}px`;
      actor.win.style.height = `${box.height}px`;
      actor.win.style.opacity = String(mix(a.opacity, b.opacity, k));
      actor.glass.style.borderRadius = `${mix(a.radius, b.radius, k)}px`;
      actor.glass.style.boxShadow = b.radius > 0 ? `0 18px 50px rgb(24 38 43 / ${(0.18 * k).toFixed(3)})` : 'none';
      actor.label.style.opacity = String(mix(a.named, b.named, k));

      const before = shot(previous.layout, a, actor.name, ms);
      const after = shot(current.layout, b, actor.name, ms);
      const view = { scale: mix(before.scale, after.scale, k), cx: mix(before.cx, after.cx, k), cy: mix(before.cy, after.cy, k) };
      actor.stage.style.transform =
        `translate(${box.width / 2}px, ${box.height / 2}px) scale(${view.scale}) translate(${-view.cx}px, ${-view.cy}px)`;

      const position = pointerAt(actor.samples, ms);
      actor.pointer.style.opacity = position ? '1' : '0';
      if (position) actor.pointer.style.transform = `translate(${position.x - 3}px, ${position.y - 2}px)`;
      for (const click of actor.clicks) {
        const age = (ms - click.t) / (RIPPLE_S * 1000);
        const showing = age >= 0 && age < 1;
        click.element.style.opacity = showing ? String(1 - age) : '0';
        click.element.style.transform = `translate(${click.x - 22}px, ${click.y - 22}px) scale(${showing ? 0.4 + age * 0.9 : 0.4})`;
      }
    }

    for (const { step, text } of captions) {
      const fade = CAPTION_FADE_S * 1000;
      const opacity = Math.min(clamp((ms - step.startMs) / fade, 0, 1), clamp((step.endMs - ms) / fade, 0, 1));
      text.style.opacity = String(opacity);
    }

    // The first frame is the thumbnail on most players, so the clip opens on the app and only fades out.
    frame.style.opacity = String(clamp((total - t) / 0.8, 0, 1));
  }

  window.addEventListener('hf-seek', (event) => renderAt(event.detail.time));
  renderAt(0);
})();
