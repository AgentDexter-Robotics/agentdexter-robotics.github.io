"use strict";

const one = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const lightbox = one("#lightbox");
const stage = one(".lightbox-stage");
const motion = matchMedia("(prefers-reduced-motion: reduce)");

function clock(seconds) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

// The teaser clock shows simulation time. Comparisons use file time at 3× playback.
const trialEncodingSpeed = 3;
const playbackSpeed = 3;
function configurePlayback(video, rate = playbackSpeed) {
  video.defaultPlaybackRate = video.playbackRate = rate;
  video.setAttribute("controlslist", "noplaybackrate");
}

// Land directly on a linked section before observing videos along the way.
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({behavior: "instant"});

// data-src always names the original for the lightbox. Inline copies share
// the same frames, clock and filename, including the mobile Planner films.
function attachInline(video, preload) {
  if (video.hasAttribute("src") || !video.dataset.src) return;
  if (video.dataset.poster) video.poster = video.dataset.poster;
  video.preload = preload;
  video.src = "assets/inline/" + video.dataset.src.split("/").pop();
}

const inlineClips = new WeakMap();
const posters = new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (isIntersecting && target.dataset.poster) target.poster = target.dataset.poster;
  }
}, {rootMargin: "260px 0px"});

function watchClip(video, onBlocked) {
  const frame = video.parentElement;
  const enlarge = frame.matches("button") ? frame : one(".zoom-vid-btn", frame);
  const status = document.createElement("span");
  status.className = "media-status";
  status.setAttribute("role", "status");
  frame.append(status);
  posters.observe(video);
  let requested = false;
  let waitingForData = false;
  let retries = 0;
  let timer;
  let failedLabel;
  let resumeAt = 0;

  function clear() {
    clearTimeout(timer);
    waitingForData = false;
    status.textContent = "";
    if (failedLabel) {
      enlarge.removeAttribute("data-retry");
      enlarge.setAttribute("aria-label", failedLabel);
      failedLabel = null;
    }
  }

  function start() {
    if (!requested || !video.paused || video.error) return;
    video.play().catch(error => {
      if (requested && error.name === "NotAllowedError") onBlocked();
    });
  }

  function retry() {
    if (!requested || document.hidden || lightbox.open) return;
    if (retries >= 2) {
      clearTimeout(timer);
      status.textContent = "Retry";
      failedLabel = enlarge.getAttribute("aria-label");
      enlarge.setAttribute("data-retry", "");
      enlarge.setAttribute("aria-label", "Retry video");
      return;
    }
    retries++;
    resumeAt = video.currentTime || resumeAt;
    // A stale CDN edge may have the page before its new compact media.
    if (video.error && retries === 2) video.src = video.dataset.src;
    video.load();
    start();
    waiting();
  }

  // Some browsers can stop advancing without ever reporting "waiting".
  // Watch the playback clock as well as network progress, only while visible.
  function watchProgress() {
    if (!requested || failedLabel) return;
    clearTimeout(timer);
    timer = setTimeout(retry, video.error ? 800 * (retries + 1) : 12000);
  }

  function waiting() {
    if (!requested || failedLabel) return;
    waitingForData = true;
    watchProgress();
  }

  video.addEventListener("waiting", waiting);
  video.addEventListener("error", waiting);
  video.addEventListener("progress", () => {
    if (waitingForData && !video.error) watchProgress();
  });
  video.addEventListener("playing", () => {
    if (!requested || video.error) return;
    clear();
    watchProgress();
  });
  video.addEventListener("timeupdate", () => {
    if (!requested || video.paused || video.seeking || video.error || video.readyState < 3) return;
    // A seek or a spurious "playing" event alone doesn't mean frames resumed.
    if (!video.played.length) return;
    retries = 0;
    if (waitingForData || failedLabel) clear();
    watchProgress();
  });
  video.addEventListener("loadedmetadata", () => {
    if (resumeAt) {
      video.currentTime = resumeAt % video.duration;
      resumeAt = 0;
    }
  });
  enlarge.addEventListener("click", event => {
    if (!failedLabel) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clear();
    retries = 0;
    retry();
  }, true);

  const clip = {
    setPlaying(shouldPlay, preview = false) {
      // Even when paused, a newly selected task needs metadata for the slider.
      if (shouldPlay || preview) attachInline(video, preview ? "metadata" : "none");
      if (!shouldPlay) {
        requested = false;
        retries = 0;
        clear();
        video.pause();
        return;
      }
      if (requested) return;
      requested = true;
      if (video.error) retry();
      else {
        if (video.readyState < 3) waiting();
        else watchProgress();
        start();
      }
    },
    seek(seconds) {
      if (video.readyState >= 1 && !video.error) {
        resumeAt = 0;
        if (Math.abs(video.currentTime - seconds) > .005) video.currentTime = seconds;
      } else resumeAt = seconds;
    },
    reset() {
      clip.setPlaying(false);
      resumeAt = 0;
      if (video.hasAttribute("src")) {
        video.removeAttribute("src");
        video.load();
      }
    }
  };
  inlineClips.set(video, clip);
}

// Never make a lagging stream fetch a moving target. It can run independently
// until there's enough contiguous data to rejoin the shared timeline.
function canAlign(video, time) {
  if (video.readyState < 3 || video.paused || video.seeking) return false;
  const end = Math.min(time + 1.25 * video.playbackRate, video.duration - .01);
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= time && video.buffered.end(i) >= end) return true;
  }
  return false;
}

const narrow = matchMedia("(max-width: 760px)");

class VideoGroup {
  constructor(root) {
    this.root = root;
    this.videos = all("video", root);
    this.toggle = one(".play-toggle", root);
    this.slider = one(".sync-controls input[type=range]", root);
    this.time = one(".time", root);
    this.playing = !motion.matches;
    this.visible = new Set();
    this.carouselIndex = 0;
    this.offset = 0;
    this.lastTime = 0;
    this.dragging = false;
    this.timeScale = root.dataset.player === "teaser" ? trialEncodingSpeed : 1;
    this.slider.title = this.timeScale === 1 ? "Replay time" : "Simulation time. Shorter clips loop within the longest trial.";

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.intersectionRatio >= .06) this.visible.add(entry.target);
        else this.visible.delete(entry.target);
      }
      this.update();
    }, {threshold: .06});

    for (const video of this.videos) {
      configurePlayback(video, root.dataset.player === "comparisons" ? playbackSpeed : 1);
      video.loop = true;
      watchClip(video, () => {
        if (this.active.every(v => v.paused)) {
          this.playing = false;
          this.update();
        }
      });
      observer.observe(video);
      video.addEventListener("loadedmetadata", () => this.setClock());
      video.addEventListener("error", () => this.setClock());
      video.addEventListener("timeupdate", () => {
        if (video === this.leader && !this.dragging) this.tick();
      });
    }
    this.toggle.onclick = () => {
      this.playing = !this.playing;
      this.update();
    };
    one('[data-action="restart"]', root).onclick = () => {
      this.playing = true;
      this.seek(0);
      this.update();
    };
    this.slider.onpointerdown = event => {
      this.slider.setPointerCapture(event.pointerId);
      this.dragging = true;
      this.update();
    };
    // Preview while dragging, then seek once on release. Keyboard input is immediate.
    this.slider.oninput = () => {
      const fraction = Number(this.slider.value) / 1000;
      if (this.dragging) this.display(fraction);
      else this.seek(fraction);
    };
    this.slider.onlostpointercapture = () => {
      this.dragging = false;
      this.seek(Number(this.slider.value) / 1000);
      this.update();
    };
    this.update();
  }

  setClock() {
    const loaded = this.active.filter(v => v.duration > 0 && !v.error);
    const previous = this.leader;
    this.leader = loaded.reduce((a, b) => a && a.duration >= b.duration ? a : b, null);
    if (previous !== this.leader) {
      this.lastTime = 0;
      this.offset = 0;
    }
    this.slider.disabled = !this.leader;
    if (!this.dragging) {
      if (this.leader) this.tick();
      else this.display(0);
    }
  }

  display(fraction) {
    this.slider.value = Math.round(fraction * 1000);
    this.slider.style.setProperty("--fill", fraction * 100 + "%");
    const duration = (this.leader?.duration || 0) * this.timeScale;
    const label = clock(fraction * duration) + " / " + clock(duration);
    this.time.textContent = label;
    this.slider.setAttribute("aria-valuetext", label);
  }

  tick() {
    if (!this.leader) return;
    const {currentTime, duration} = this.leader;
    // A natural wrap of the longest trial must not cut a shorter trial in half.
    if (this.lastTime > duration * .75 && currentTime < duration * .25) this.offset += duration;
    this.lastTime = currentTime;
    this.display(currentTime / duration);
    if (this.leader.paused || this.leader.seeking || this.leader.readyState < 3) return;
    for (const v of this.active) {
      if (v === this.leader || !v.duration) continue;
      const expected = (this.offset + currentTime) % v.duration;
      const drift = Math.abs(v.currentTime - expected);
      if (Math.min(drift, v.duration - drift) > .18 && canAlign(v, expected)) {
        v.currentTime = expected;
      }
    }
  }

  seek(fraction) {
    const duration = this.leader?.duration || 0;
    this.offset = 0;
    this.lastTime = 0;
    const t = fraction * duration;
    for (const v of this.active) {
      const target = v.duration ? t % v.duration : t;
      inlineClips.get(v).seek(fraction === 1 && v.duration === duration ? Math.max(0, duration - .01) : target);
    }
    this.display(fraction);
  }

  update() {
    const foreground = !lightbox.open && !document.hidden;
    const canPlay = this.playing && !this.dragging;
    const carousel = narrow.matches && this.root.dataset.player === "teaser";
    const panel = this.videos.filter((v, i) => !v.closest("[hidden]") && (!carousel || i === this.carouselIndex));
    const visible = panel.filter(v => this.visible.has(v));
    // Keep the controls usable just below a row that has scrolled out of view.
    this.active = visible.length ? visible : panel;
    this.toggle.dataset.action = this.playing ? "pause" : "play";
    this.toggle.title = this.playing ? "Pause" : "Play";
    this.toggle.setAttribute("aria-label", this.toggle.title);
    one("use", this.toggle).setAttribute("href", "#i-" + this.toggle.dataset.action);
    for (const v of this.videos) {
      const shown = foreground && visible.includes(v);
      inlineClips.get(v).setPlaying(shown && canPlay, shown && !this.playing);
    }
    this.setClock();
  }
}

const theater = one("#comparisons");
const players = all("[data-player]").map(el => new VideoGroup(el));
const refreshPlayers = () => players.forEach(player => player.update());
document.addEventListener("visibilitychange", refreshPlayers);
window.addEventListener("pageshow", refreshPlayers);
narrow.addEventListener("change", refreshPlayers);
motion.addEventListener("change", () => {
  for (const player of players) player.playing = !motion.matches;
  refreshPlayers();
});

const taskTabs = all(".task-tabs button");
const comparison = players.find(player => player.root.dataset.player === "comparisons");
const teaser = players.find(player => player.root.dataset.player === "teaser");
const reel = one(".teaser-strip .video-grid");
// Each goal starts at the corresponding decision in the recorded trial. The
// 30 fps movies show one frame per three simulation steps, plus a final hold.
function bindGoals(video, line) {
  const goals = all("[data-step]", line);
  const times = goals.map(el => Math.ceil(Number(el.dataset.step) / trialEncodingSpeed) / 30);
  let active;
  const update = () => {
    const index = times.findLastIndex(start => video.currentTime >= start);
    if (index === active) return;
    active = index;
    goals.forEach((goal, i) => { goal.hidden = i !== index; });
  };
  update();
  video.addEventListener("seeking", update);
  video.addEventListener("seeked", update);
  // Native cues follow each video's own clock, including shorter loops and scrubbing.
  if (window.VTTCue && video.addTextTrack) {
    const track = video.addTextTrack("metadata", "Agent goals", "en");
    track.mode = "hidden";
    track.oncuechange = update;
    const loadCues = () => goals.forEach((goal, i) => {
      track.addCue(new VTTCue(times[i], times[i + 1] ?? video.duration, goal.textContent));
    });
    if (video.readyState >= 1) loadCues();
    else video.addEventListener("loadedmetadata", loadCues, {once: true});
  } else {
    video.addEventListener("timeupdate", update);
  }
}
for (const video of teaser.videos) {
  bindGoals(video, one(".agent-goal", video.closest(".vid-card")));
}

const reelTabs = all(".hero-tabs button");
function selectReel(index) {
  if (index === teaser.carouselIndex || !reelTabs[index]) return;
  teaser.carouselIndex = index;
  reelTabs.forEach((tab, i) => tab.setAttribute("aria-pressed", i === index));
  teaser.update();
  teaser.seek(0);
}
let reelTimer;
reelTabs.forEach((button, i) => {
  button.onclick = () => {
    clearTimeout(reelTimer);
    selectReel(i);
    reel.scrollTo({left: i * reel.clientWidth, behavior: motion.matches ? "instant" : "smooth"});
  };
});
reel.addEventListener("scroll", () => {
  clearTimeout(reelTimer);
  // Don't fetch a middle slide just because a swipe passes through it.
  reelTimer = setTimeout(() => selectReel(Math.round(reel.scrollLeft / reel.clientWidth)), 100);
}, {passive: true});

function showTask(tab) {
  taskTabs.forEach(button => {
    button.setAttribute("aria-selected", String(button === tab));
    button.tabIndex = button === tab ? 0 : -1;
  });
  all(".task-panel").forEach(panel => {
    const visible = panel.id === tab.getAttribute("aria-controls");
    panel.hidden = !visible;
    panel.classList.toggle("active", visible);
  });
  comparison.update();
  comparison.seek(0);
  for (const v of comparison.videos) {
    if (v.closest("[hidden]") && v.networkState === HTMLMediaElement.NETWORK_LOADING) {
      inlineClips.get(v).reset();
    }
  }
}
taskTabs.forEach((tab, index) => {
  tab.onclick = () => showTask(tab);
  tab.onkeydown = event => {
    const next = {ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: taskTabs.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = taskTabs[(next + taskTabs.length) % taskTabs.length];
    target.focus();
    showTask(target);
  };
});

// Native modal focus management and Escape handling.
const zoom = one("#lbZoomBtn");
function showMedia(media, title, rate = playbackSpeed) {
  const isVideo = media instanceof HTMLVideoElement;
  stage.replaceChildren(media);
  const caption = one("#lightboxCaption");
  caption.textContent = title;
  caption.hidden = !isVideo;
  zoom.hidden = isVideo;
  zoom.setAttribute("aria-pressed", "false");
  one("span", zoom).textContent = "1:1";
  lightbox.showModal();
  syncWorkspace();
  scheduleGrasp();
  refreshPlayers();
  stage.scrollTo(0, 0);
  if (isVideo) {
    configurePlayback(media, rate);
    media.play().catch(() => { media.controls = true; });
  }
}
one("#lbCloseBtn").onclick = () => lightbox.close();
lightbox.onclick = e => {
  if (e.target === lightbox || e.target === stage) lightbox.close();
};
lightbox.onclose = () => {
  const video = one("video", stage);
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  stage.replaceChildren();
  refreshPlayers();
};

// Use the original pixels of Figure 2 for both the hit areas and the enlarged crops.
const pipeline = one("#fig-2 .pipeline");
const pipelineMap = one(".pipeline-map", pipeline);
const pipelineImage = one("img", pipelineMap);
const figureWidth = Number(pipelineImage.getAttribute("width"));
const figureHeight = Number(pipelineImage.getAttribute("height"));
const panelTop = 28, panelHeight = 1117;
pipelineMap.style.setProperty("--pipeline-image", `url("${pipelineImage.src}")`);
const components = [
  {left: 38, width: 818, title: "Agentic Reasoning",
    text: one(".pipeline-detail p", pipeline).textContent},
  {left: 1003, width: 678, title: "Language-to-Control Interface",
    text: "The interface translates “point the tip straight down” into possible positions and angles for the screwdriver. It rules out collisions and selects a pose the hand is likely to reach and hold."},
  {left: 1828, width: 932, title: "In-Hand Control Policy",
    text: "The reachability scorer estimates how likely the controller is to reach and hold each pose. The in-hand controller then coordinates the fingers to turn the screwdriver to the selected pose."}
];

function selectComponent(index) {
  const {title, text} = components[index];
  for (const view of all(".pipeline")) {
    const buttons = all(".pipeline-map button", view);
    if (buttons[index].getAttribute("aria-pressed") === "true") continue;
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", i === index));
    const detail = one(".pipeline-detail", view);
    one("h3", detail).textContent = title;
    one("p", detail).textContent = text;
    detail.scrollTop = 0;
  }
}

const percent = (n, total) => n / total * 100 + "%";
components.forEach(({left, width, title}, index) => {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.component = index;
  button.setAttribute("aria-label", title);
  button.setAttribute("aria-pressed", index === 0);
  button.style.left = percent(left, figureWidth);
  button.style.width = percent(width, figureWidth);
  button.style.top = percent(panelTop, figureHeight);
  button.style.height = percent(panelHeight, figureHeight);
  // Background positions are relative to the space left after sizing the image.
  button.style.setProperty("--crop-size", percent(figureWidth, width) + " " + percent(figureHeight, panelHeight));
  button.style.setProperty("--crop-position", percent(left, figureWidth - width) + " " + percent(panelTop, figureHeight - panelHeight));
  pipelineMap.append(button);
});

function bindPipeline(view) {
  const detail = one(".pipeline-detail", view);
  all(".pipeline-map button", view).forEach((button, index) => {
    button.onpointerenter = event => {
      if (event.pointerType !== "touch") selectComponent(index);
    };
    button.onfocus = () => {
      if (button.matches(":focus-visible")) selectComponent(index);
    };
    button.onclick = event => {
      selectComponent(index);
      if (!lightbox.open && event.pointerType !== "mouse" && detail.getBoundingClientRect().bottom > innerHeight) {
        detail.scrollIntoView({block: "nearest"});
      }
    };
  });
}
bindPipeline(pipeline);
pipelineMap.ondblclick = () => {
  const expanded = pipeline.cloneNode(true);
  bindPipeline(expanded);
  showMedia(expanded, one("#method h2").textContent);
};

function toggleZoom(x = .5, y = .5) {
  const img = one("img", stage);
  const map = one(".pipeline-map", stage);
  const full = map ? map.classList.toggle("full-size") : img.classList.toggle("zoomed");
  zoom.setAttribute("aria-pressed", String(full));
  one("span", zoom).textContent = full ? "Fit" : "1:1";
  const viewport = map ? map.parentElement : stage;
  if (map) {
    const selected = one('[aria-pressed="true"]', map);
    x = (selected.offsetLeft + selected.offsetWidth / 2) / map.clientWidth;
    y = (selected.offsetTop + selected.offsetHeight / 2) / map.clientHeight;
  }
  viewport.scrollTo(img.clientWidth * x - viewport.clientWidth / 2, img.clientHeight * y - viewport.clientHeight / 2);
}
zoom.onclick = () => toggleZoom();
all(".figure-view").forEach(button => {
  button.onclick = () => {
    const original = one("img", button);
    const img = new Image();
    img.src = original.src;
    img.alt = original.alt;
    img.onclick = e => toggleZoom(e.offsetX / img.clientWidth, e.offsetY / img.clientHeight);
    showMedia(img, original.alt);
  };
});
all(".zoom-vid-btn, .detail-btn").forEach(button => {
  button.onclick = () => {
    const source = one("video", button.parentElement);
    const detail = button.dataset.clip;
    const video = document.createElement("video");
    video.controls = video.muted = video.playsInline = video.loop = true;
    video.poster = detail ? "assets/posters/screw_run05_closeup.webp" : source.poster || source.dataset.poster;
    video.src = detail || source.dataset.src;
    const label = detail ? "AgentDexter · Final tightening" : source.getAttribute("aria-label");
    const goals = !detail && one(".agent-goal", button.parentElement);
    if (goals) video.currentTime = source.currentTime;
    showMedia(video, label, detail ? playbackSpeed : source.defaultPlaybackRate);
    if (goals) {
      const copy = goals.cloneNode(true);
      copy.id = "lightboxGoal";
      video.setAttribute("aria-describedby", copy.id);
      stage.append(copy);
      bindGoals(video, copy);
    }
  };
});

// Paper Table I. Within each task, values follow the legend order.
const chart = one(".chart");
const plot = one(".bar-chart");
const benchmarks = [
  {task: "Hammer", trials: 10, wins: [10, 9, 10, 10], rotation: [396.0, 266.4, 220.9, 205.4], tokens: [726, 1216, 242, 405]},
  {task: "Light bulb", trials: 10, wins: [5, 10, 10, 10], rotation: [1872.8, 1016.2, 379.9, 174.6], tokens: [1928, 2499, 444, 298]},
  {task: "Screwdriver", trials: 10, wins: [0, 0, 0, 5], rotation: [1393.8, 1316.3, 1006.9, 429.1], tokens: [2537, 12777, 3596, 1934]},
  {task: "Overall", trials: 30, wins: [15, 19, 20, 25], rotation: [1220.9, 866.3, 535.9, 269.7], tokens: [1730, 5497, 1427, 879]}
];
const labels = all(".legend span").map(span => span.textContent);
const axes = {success: 100, rotation: 2000, tokens: 14000};
const descriptions = {
  success: "Success rate by task and method",
  rotation: "Mean cumulative tool center point rotation per trial, including failures",
  tokens: "Mean model tokens per trial in thousands, including failures"
};

// Keep one set of bars. Rapid switches start at the last drawn frame.
function tween(duration, draw) {
  if (motion.matches || !duration) {
    draw(1);
    return () => {};
  }
  let frame;
  const start = performance.now();
  function tick(now) {
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    draw(1 - (1 - t) ** 4);
    if (t < 1) frame = requestAnimationFrame(tick);
  }
  tick(start);
  return () => cancelAnimationFrame(frame);
}
const guides = [0, .5, 1].map(level => {
  const line = document.createElement("div");
  line.className = "guide";
  line.style.bottom = level * 100 + "%";
  line.setAttribute("aria-hidden", "true");
  line.innerHTML = "<span></span>";
  plot.append(line);
  return line.firstElementChild;
});
const bars = benchmarks.flatMap(result => {
  const {task} = result;
  const group = document.createElement("div");
  group.className = task === "Overall" ? "bar-group bar-group-overall" : "bar-group";
  const columns = labels.map((label, method) => {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.setAttribute("role", "img");
    bar.innerHTML = "<span></span>";
    group.append(bar);
    return {bar, result, method, value: 0, height: 0};
  });
  const caption = document.createElement("div");
  caption.className = "bar-label";
  caption.textContent = task;
  group.append(caption);
  plot.append(group);
  return columns;
});
let stopChart;
function renderChart(metric) {
  stopChart?.();
  const duration = chart.dataset.metric ? 620 : 0;
  chart.dataset.metric = metric;
  chart.setAttribute("aria-busy", "true");
  all("[data-view]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.view === metric));
  });
  plot.setAttribute("aria-label", descriptions[metric]);
  plot.title = descriptions[metric];
  const max = axes[metric];
  const units = {success: "%", rotation: "°", tokens: "k tokens"};
  const format = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: metric === "rotation" ? 1 : 0,
    maximumFractionDigits: metric === "tokens" ? 0 : 1
  });
  guides.forEach((guide, i) => { guide.textContent = (i * max / 2).toLocaleString("en-US"); });
  const transitions = bars.map(item => {
    const {bar, method, result, value, height} = item;
    const {task, trials, wins} = result;
    const target = metric === "success" ? wins[method] * 100 / trials : result[metric][method];
    const count = metric === "success" ? " (" + wins[method] + "/" + trials + ")" : "";
    bar.title = task + " · " + labels[method] + " · " + format.format(target) + units[metric] + count;
    bar.setAttribute("aria-label", bar.title);
    return t => {
      item.value = value * (1 - t) + target * t;
      item.height = height * (1 - t) + target / max * 100 * t;
      bar.style.setProperty("--h", item.height + "%");
      bar.firstElementChild.textContent = format.format(item.value);
    };
  });
  stopChart = tween(duration, t => {
    transitions.forEach(draw => draw(t));
    if (t === 1) chart.setAttribute("aria-busy", "false");
  });
}
all("[data-view]").forEach(button => {
  button.onclick = () => renderChart(button.dataset.view);
});
renderChart("success");

// Both recordings pause after lifting. The edit then aligns the two decisions.
const choicePlayer = players.find(player => player.root.dataset.player === "planner");
const choiceVideo = choicePlayer.videos[0];
const choiceButton = one(".choice-film");
const choiceTabs = all("[data-choice]");
const stacked = matchMedia("(max-width: 650px) and (orientation: portrait)");
const choiceSources = {
  screwdriver: [
    ["assets/videos/choice-screwdriver-motion.mp4?v=stage39", "assets/posters/choice-screwdriver-motion.webp?v=stage39"],
    ["assets/videos/choice-screwdriver-motion-mobile.mp4?v=stage39", "assets/posters/choice-screwdriver-motion-mobile.webp?v=stage39"]
  ],
  bulb: [
    ["assets/videos/choice-bulb-motion.mp4?v=stage39", "assets/posters/choice-bulb-motion.webp?v=stage39"],
    ["assets/videos/choice-bulb-motion-mobile.mp4?v=stage39", "assets/posters/choice-bulb-motion-mobile.webp?v=stage39"]
  ],
  hammer: [
    ["assets/videos/choice-hammer-motion.mp4?v=stage39", "assets/posters/choice-hammer-motion.webp?v=stage39"],
    ["assets/videos/choice-hammer-motion-mobile.mp4?v=stage39", "assets/posters/choice-hammer-motion-mobile.webp?v=stage39"]
  ]
};
let currentChoice = choiceTabs[0];
function loadChoice(tab, position = 0) {
  currentChoice = tab;
  choiceTabs.forEach(button => button.setAttribute("aria-pressed", button === tab));
  const task = tab.dataset.choice;
  const [src, poster] = choiceSources[task][Number(stacked.matches)];
  const clip = inlineClips.get(choiceVideo);
  clip.reset();
  choiceButton.setAttribute("aria-label", "Enlarge the " + tab.textContent.toLowerCase() + " comparison of wrist and finger motion after pickup");
  choiceVideo.dataset.poster = poster;
  choiceVideo.dataset.src = src;
  if (choiceVideo.hasAttribute("poster") || choicePlayer.visible.size) choiceVideo.poster = poster;
  clip.seek(position);
  choicePlayer.update();
}
choiceTabs.forEach(button => {
  button.onclick = () => {
    if (button !== currentChoice) loadChoice(button);
  };
});
stacked.addEventListener("change", () => loadChoice(currentChoice, choiceVideo.currentTime));
one('[data-action="split"]').onclick = () => {
  inlineClips.get(choiceVideo).seek(Number(currentChoice.dataset.split) - .3);
  choicePlayer.playing = true;
  choicePlayer.update();
};
choiceButton.onclick = () => {
  const enlarged = choiceVideo.cloneNode();
  enlarged.src = choiceVideo.dataset.src;
  enlarged.removeAttribute("aria-hidden");
  enlarged.muted = enlarged.controls = true;
  enlarged.currentTime = choiceVideo.currentTime;
  showMedia(enlarged, currentChoice.textContent + " · AgentDexter without Planner vs. AgentDexter", choiceVideo.defaultPlaybackRate);
};
loadChoice(currentChoice);

// Figure 4. One encoded row keeps all three methods on the same replay timeline.
// The example outcome is separate from the number of successes in eight trials.
const grasp = one(".grasp-demo");
const variants = all(".grasp-head [data-short]", grasp).map(header => header.dataset.short);
const examples = [
  {name: "Light bulb", command: "Tilt base down-right", scores: [0, 3, 8], drops: 0,
    poster: "assets/figures/grasp/bulb-comparison.webp", src: "assets/figures/grasp/bulb-comparison.mp4"},
  {name: "Hammer", command: "Tilt hammer head down", scores: [0, 0, 7], drops: 6,
    poster: "assets/figures/grasp/hammer-comparison.webp", src: "assets/figures/grasp/hammer-comparison.mp4"},
  {name: "Screwdriver", command: "Point tip straight down", scores: [0, 3, 8], drops: 3,
    poster: "assets/figures/grasp/screwdriver-comparison.webp", src: "assets/figures/grasp/screwdriver-comparison.mp4"}
];
const playGrasp = one(".grasp-play");
let graspPlaying = !motion.matches;
const graspInView = new Set();

const graspClips = examples.map(({name, command, scores, drops, poster, src}) => {
  const line = document.createElement("div");
  line.className = "grasp-row";
  line.setAttribute("role", "row");
  const outcomes = ["Missed target", drops ? "Dropped" : "Held briefly", "Success"];
  line.innerHTML = `
    <div class="grasp-start" role="rowheader"><strong>${name}</strong><span>“${command}”</span></div>
    <div class="mobile-methods" aria-hidden="true">${variants.map(label => `<span>${label}</span>`).join("")}</div>
    <button type="button" class="grasp-replay" aria-label="Watch ${name.toLowerCase()} comparison at full size">
      <video width="1344" height="336" muted loop playsinline preload="none" data-poster="${poster}" data-src="${src}" aria-hidden="true"></video>
    </button>
    ${scores.map((value, i) => `<div class="grasp-cell" role="cell">
      <strong class="outcome ${i === 2 ? "success" : i === 1 && drops ? "dropped" : "failed"}">${outcomes[i]}</strong>
      <span class="grasp-score"><b>${value}/8</b> successful</span>
    </div>`).join("")}`;
  grasp.append(line);
  const clip = one("video", line);
  configurePlayback(clip);
  watchClip(clip, () => {
    graspPlaying = false;
    scheduleGrasp();
  });
  one(".grasp-replay", line).onclick = () => {
    const enlarged = clip.cloneNode();
    enlarged.src = clip.dataset.src;
    enlarged.removeAttribute("aria-hidden");
    enlarged.controls = enlarged.muted = true;
    enlarged.currentTime = clip.currentTime;
    showMedia(enlarged, name + " · " + variants.join(" / "));
  };
  if (drops) {
    const index = document.createElement("div");
    index.className = "drop-index";
    index.setAttribute("role", "group");
    index.setAttribute("aria-label", name + " drop replays");
    const steps = Array.from({length: drops}, (_, i) => {
      const button = document.createElement("button");
      button.title = `Replay ${name.toLowerCase()} drop ${i + 1} of ${drops}`;
      button.setAttribute("aria-label", button.title);
      button.onclick = () => {
        const seek = () => { clip.currentTime = i * clip.duration / drops; };
        if (clip.readyState >= 1) seek();
        else clip.onloadedmetadata = seek;
        graspPlaying = true;
        scheduleGrasp();
      };
      index.append(button);
      return button;
    });
    index.insertAdjacentHTML("beforeend", `<span>${drops} drops</span>`);
    const updateDrop = () => {
      const position = clip.duration ? clip.currentTime / clip.duration : 0;
      const current = Math.min(drops - 1, Math.floor(position * drops));
      steps.forEach((button, i) => button.setAttribute("aria-pressed", i === current));
    };
    one(".dropped", line).parentElement.append(index);
    clip.ontimeupdate = clip.onseeked = updateDrop;
    updateDrop();
  }
  return clip;
});

function scheduleGrasp() {
  const active = graspPlaying && !document.hidden && !lightbox.open;
  one("use", playGrasp).setAttribute("href", graspPlaying ? "#i-pause" : "#i-play");
  one("span", playGrasp).textContent = graspPlaying ? "Pause replays" : "Play replays";
  for (const clip of graspClips) {
    inlineClips.get(clip).setPlaying(active && graspInView.has(clip));
  }
}
playGrasp.onclick = () => {
  graspPlaying = !graspPlaying;
  scheduleGrasp();
};
const graspObserver = new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (isIntersecting) graspInView.add(target);
    else graspInView.delete(target);
  }
  scheduleGrasp();
});
graspClips.forEach(clip => graspObserver.observe(clip));

document.addEventListener("visibilitychange", scheduleGrasp);
lightbox.addEventListener("close", scheduleGrasp);
motion.addEventListener("change", () => {
  graspPlaying = !motion.matches;
  scheduleGrasp();
});
scheduleGrasp();


// Preload into the actual player, so scrolling or switching tabs can reuse
// the same request. Give visible clips at least 3 seconds of playback first.
const nearby = new Set();
const pageVideos = [...players.flatMap(group => group.videos), ...graspClips];
function bufferedAhead(video) {
  if (video.readyState < 3 || video.seeking) return false;
  const until = Math.min(video.duration - .01, video.currentTime + 3 * video.playbackRate);
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= video.currentTime && video.buffered.end(i) >= until) return true;
  }
  return false;
}
let warmTimer;
function scheduleWarmup() {
  if (warmTimer || document.hidden || lightbox.open || motion.matches) return;
  const network = navigator.connection;
  if (network?.saveData || /2g/.test(network?.effectiveType)) return;
  warmTimer = setTimeout(() => {
    warmTimer = null;
    if (document.hidden || lightbox.open || motion.matches) return;
    const running = pageVideos.filter(v => !v.paused);
    if (!running.every(bufferedAhead)) return;
    for (const v of nearby) {
      if (!v.closest("[hidden]") && !v.hasAttribute("src") && v.getBoundingClientRect().top >= innerHeight) {
        attachInline(v, "auto");
      }
    }
    // Only look one tab ahead, and only after all current clips are loaded.
    const current = running.filter(v => comparison.visible.has(v));
    if (!current.length || current.length !== all(".task-panel.active video", theater).length || !current.every(v => v.buffered.length && v.buffered.start(0) === 0 &&
        v.buffered.end(0) >= v.duration - .01)) return;
    const next = one(".task-panel.active", theater)?.nextElementSibling;
    if (next?.classList.contains("task-panel")) {
      for (const v of all("video", next)) attachInline(v, "auto");
    }
  }, 350);
}
const previewObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) nearby.add(entry.target);
    else nearby.delete(entry.target);
  }
  scheduleWarmup();
}, {rootMargin: "0px 0px 650px"});
for (const v of pageVideos) {
  previewObserver.observe(v);
  v.addEventListener("progress", scheduleWarmup);
  v.addEventListener("playing", scheduleWarmup);
}
document.addEventListener("visibilitychange", scheduleWarmup);
lightbox.addEventListener("close", scheduleWarmup);

// Read both lines from the same paired measurements shown in Table IV.
const trendTable = one('[aria-labelledby="table-iv"].booktabs');
const trendButtons = all(".trend-tabs button");
const trendPlots = all(".trend-plot");
const scales = [[40, 60, 80, 100], [0, 10, 20, 30, 40]];
const xPositions = [10, 50, 90];
trendPlots.forEach((plot, i) => {
  const ticks = scales[i];
  for (const [j, value] of ticks.entries()) {
    const line = document.createElement("span");
    line.className = "guide";
    line.style.bottom = (100 * j / (ticks.length - 1)) + "%";
    line.innerHTML = "<span>" + value + "%</span>";
    plot.append(line);
  }
  plot.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline vector-effect="non-scaling-stroke" /></svg>');
  variants.forEach((label, j) => {
    const point = document.createElement("span");
    point.className = "trend-point";
    point.style.left = xPositions[j] + "%";
    point.innerHTML = "<b></b>";
    const caption = document.createElement("span");
    caption.className = "trend-label";
    caption.style.left = point.style.left;
    caption.textContent = label;
    plot.append(point, caption);
  });
});
let cancelTrend;
function showTrends(tab) {
  cancelTrend?.();
  const col = Number(tab.dataset.col);
  const pairs = [...trendTable.tBodies[0].rows].map(row =>
    row.cells[col].textContent.split("/").map(value => parseFloat(value))
  );
  trendButtons.forEach(b => b.setAttribute("aria-pressed", b === tab));
  const count = trendTable.rows[0].cells[col].textContent.match(/\((.+)\)/)[1];
  const note = one(".trend-note");
  note.textContent = count + " trials per method." + (col === 3 ? " * See Table IV." : "");
  const draws = trendPlots.map((plot, i) => {
    const points = all(".trend-point", plot);
    const from = points.map(p => parseFloat(p.dataset.value));
    const ticks = scales[i];
    const line = one("polyline", plot);
    const values = pairs.map(pair => pair[i]);
    plot.setAttribute("aria-label", tab.textContent + " · " + plot.previousElementSibling.textContent + " · " +
      variants.map((label, j) => label + " " + values[j].toFixed(1) + "%").join(", "));
    return t => {
      const coords = points.map((point, j) => {
        const value = t === 1 ? values[j] : from[j] * (1 - t) + values[j] * t;
        const y = 100 * (ticks.at(-1) - value) / (ticks.at(-1) - ticks[0]);
        point.dataset.value = value;
        point.style.top = y + "%";
        point.firstChild.textContent = value.toFixed(1) + "%" + (col === 3 && i === 1 && j === 0 ? "*" : "");
        return xPositions[j] + "," + y;
      });
      line.setAttribute("points", coords.join(" "));
    };
  });
  cancelTrend = tween(one(".trend-point").dataset.value ? 480 : 0, t => draws.forEach(draw => draw(t)));
}
trendButtons.forEach(b => { b.onclick = () => showTrends(b); });
showTrends(trendButtons[0]);

// Figure 5. Each trial contributes once per occupied 3 mm cell. The time bins
// align trials by fraction completed, so every final map matches the paper.
function setupWorkspace() {
  const tasks = {
    bulb: ["assets/workspace/bulb.bin?v=stage35", [0.514, 0.528, 0.340, 0.256], "51.5%", "installing the bulb", [10, 8, 3, 0]],
    screwdriver: ["assets/workspace/screwdriver.bin?v=stage35", [0.507, 0.472, 0.563, 0.339], "28.1%", "tightening the screw", [9, 7, 7, 0]],
    hammer: ["assets/workspace/hammer.bin?v=stage35", [0.314, 0.215, 0.193, 0.187], "13.0%", "hammering the nail", [1, 1, 0, 1]]
  };
  const root = one(".area-view");
  const tabs = all("[data-area]");
  const controls = one(".study-controls", root);
  const slider = one("input", controls);
  const toggle = one(".play-toggle", controls);
  const last = Number(slider.max);
  const width = 627, height = 535;
  const colors = ["f6f9fb","d2e9ee","b0dce4","8cccd7","68bbc9","42a7ba","208fa7","117990","0f637c","104b65","0b354d"];
  const palette = colors.map(hex => {
    const rgb = hex.match(/../g).map(c => parseInt(c, 16));
    return new Uint32Array(new Uint8Array([...rgb, 255]).buffer)[0];
  });
  const maps = labels.map(name => {
    const panel = document.createElement("div");
    panel.className = "area-panel";
    panel.innerHTML = `<strong>${name}</strong><div class="area-map">
      <canvas width="${width}" height="${height}" role="img" aria-label="${name} arm coverage"></canvas></div>
      <span class="area-value"></span><div class="area-bar"></div><div class="area-limit"></div>`;
    one(".area-plots", root).append(panel);
    const ctx = one("canvas", panel).getContext("2d");
    const image = ctx.createImageData(width, height);
    return {panel, ctx, image, pixels: new Uint32Array(image.data.buffer),
      counts: new Uint8Array(width * height), value: one(".area-value", panel), total: 0};
  });
  const cache = new Map();
  let task = tabs[0].dataset.area;
  let frames, current = -1, visible = false, playing = !motion.matches;
  let raf, start;

  // Each time bin holds horizontal runs, packed as length (13 bits) and
  // pixel offset (19 bits). Adding or removing runs also supports scrubbing.
  function unpack(data) {
    const words = new Uint32Array(data);
    let i = 0;
    const frames = maps.map(() => Array.from({length: last + 1}, () => {
      const size = words[i++];
      const runs = words.subarray(i, i + size);
      i += size;
      return runs;
    }));
    if (i !== words.length) throw new Error("Invalid workspace animation");
    return frames;
  }
  function showValue(map, area) {
    map.value.textContent = area.toFixed(3) + " m²";
    map.panel.style.setProperty("--area", area / .6 * 100 + "%");
  }
  function draw(next) {
    if (!frames || next === current) return;
    const step = next > current ? 1 : -1;
    maps.forEach((map, index) => {
      for (let t = current; t !== next; t += step) {
        const runs = frames[index][step > 0 ? t + 1 : t];
        for (const run of runs) {
          const offset = run & 0x7ffff, length = run >>> 19;
          map.total += step * length;
          for (let p = offset; p < offset + length; p++) {
            map.counts[p] += step;
            map.pixels[p] = palette[map.counts[p]];
          }
        }
      }
      map.ctx.putImageData(map.image, 0, 0);
      showValue(map, map.total * .003 * .003 / 10);
    });
    current = next;
    const percent = Math.round(next / last * 100) + "%";
    slider.value = next;
    slider.style.setProperty("--fill", percent);
    slider.setAttribute("aria-valuetext", percent);
    one(".area-percent", controls).textContent = percent;
  }
  function animate(now) {
    const duration = 6500;
    if (start == null) start = now - current / last * duration;
    draw(Math.min(last, Math.round((now - start) / duration * last)));
    if (current === last) {
      playing = false;
      sync();
    } else raf = requestAnimationFrame(animate);
  }
  function sync() {
    cancelAnimationFrame(raf);
    start = null;
    const action = playing ? "Pause" : current === last ? "Replay" : "Play";
    toggle.title = action;
    toggle.setAttribute("aria-label", action);
    one("use", toggle).setAttribute("href", playing ? "#i-pause" : "#i-play");
    if (visible && playing && frames && !document.hidden && !lightbox.open) raf = requestAnimationFrame(animate);
  }
  async function select(tab) {
    const key = task = tab.dataset.area;
    const [url, values, reduction, activity, limits] = tasks[key];
    tabs.forEach(button => button.setAttribute("aria-pressed", button === tab));
    one(".area-summary").innerHTML = `When ${activity}, AgentDexter sweeps <strong>${reduction} less area</strong> than AGP on average over ten trials.`;
    current = -1;
    frames = null;
    playing = !motion.matches;
    sync();
    root.classList.remove("area-static");
    root.setAttribute("aria-busy", "true");
    one(".area-error", root).hidden = true;
    controls.hidden = false;
    all("button, input", controls).forEach(el => el.disabled = true);
    maps.forEach((map, i) => {
      map.total = 0;
      map.counts.fill(0);
      map.pixels.fill(palette[0]);
      map.ctx.putImageData(map.image, 0, 0);
      showValue(map, values[i]);
      one(".area-limit", map.panel).textContent = limits[i] + "/10 near limit";
    });
    try {
      if (!cache.has(key)) {
        const response = await fetch(url);
        if (!response.ok) throw new Error(response.status);
        cache.set(key, unpack(await response.arrayBuffer()));
      }
      if (key !== task) return;
      frames = cache.get(key);
      all("button, input", controls).forEach(el => el.disabled = false);
      draw(playing ? 0 : last);
      sync();
    } catch {
      if (key !== task) return;
      root.classList.add("area-static");
      controls.hidden = true;
      one(".area-error", root).hidden = false;
    } finally {
      if (key === task) root.removeAttribute("aria-busy");
    }
  }
  toggle.onclick = () => {
    if (current === last) draw(0);
    playing = !playing;
    sync();
  };
  one('[data-action="restart"]', controls).onclick = () => { draw(0); playing = true; sync(); };
  one('[data-action="end"]', controls).onclick = () => { draw(last); playing = false; sync(); };
  slider.oninput = () => { playing = false; draw(Number(slider.value)); sync(); };
  tabs.forEach(tab => tab.onclick = () => select(tab));
  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio >= .4;
    sync();
  }, {threshold: .4}).observe(root);
  new IntersectionObserver(([entry], observer) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    if (current < 0 && !root.hasAttribute("aria-busy")) select(tabs.find(tab => tab.dataset.area === task));
  }, {rootMargin: "400px"}).observe(root);
  document.addEventListener("visibilitychange", sync);
  lightbox.addEventListener("close", sync);
  motion.addEventListener("change", () => {
    if (motion.matches) { playing = false; draw(last); sync(); }
  });
  return sync;
}
const syncWorkspace = setupWorkspace();

const copy = one("#copyBibBtn");
let copyReset;
copy.onclick = async () => {
  const citation = one("#bibtexCode");
  let copied = false;
  try {
    await navigator.clipboard.writeText(citation.textContent);
    copied = true;
  } catch {
    const range = document.createRange();
    range.selectNodeContents(citation);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copied = document.execCommand("copy");
    if (copied) selection.removeAllRanges();
  }
  one("span", copy).textContent = copied ? "Copied" : "Select & copy";
  clearTimeout(copyReset);
  copyReset = setTimeout(() => { one("span", copy).textContent = "Copy"; }, 2000);
};

const sections = all("main > section");
const nav = all(".nav-links a");
const presenting = new URLSearchParams(location.search).get("present") === "1";
const drawNotes = presenting ? enablePresentation() : null;
const header = one("header");
let current = -1;

function updateSection() {
  header.classList.toggle("is-visible", scrollY > 0);
  header.classList.toggle("on-dark", theater.getBoundingClientRect().bottom > header.offsetHeight / 2);
  const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const index = atEnd ? sections.length - 1 :
    Math.max(0, sections.filter(section => section.getBoundingClientRect().top <= innerHeight * .32).length - 1);
  if (current === index) return;
  current = index;
  for (const link of nav) {
    if (link.hash === "#" + sections[index].id) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
  drawNotes?.(index);
}
let queued = false;
window.addEventListener("scroll", () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    updateSection();
  });
}, {passive: true});
window.addEventListener("resize", updateSection);
updateSection();

// Content stays visible if animation is disabled or the script fails to load.
if (!motion.matches) {
  const reveals = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      reveals.unobserve(target);
      target.classList.add("reveal");
      if (!target.matches(".kpis")) continue;
      const numbers = all("[data-count]", target).map(el => {
        const text = el.textContent;
        return t => { el.textContent = (Number(text) * t).toFixed(text.includes(".") ? 1 : 0); };
      });
      tween(1050, t => numbers.forEach(draw => draw(t)));
    }
  });
  for (const section of sections) {
    all(".hero-heading, .teaser-strip, .kpis, h2, .intro, .resources, .motion-flow, #fig-1, .study, .results-plot, .table-wrap, pre", section)
      .forEach((el, i) => {
        el.style.setProperty("--delay", Math.min(i, 2) * 75 + "ms");
        reveals.observe(el);
      });
  }
  if (matchMedia("(hover:hover)").matches) {
    document.addEventListener("pointermove", event => {
      const target = event.target.closest(".dark button, .dark .vid-frame");
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty("--mx", event.clientX - rect.left + "px");
      target.style.setProperty("--my", event.clientY - rect.top + "px");
    }, {passive: true});
  }
}

function enablePresentation() {
  const speakerNotes = {
    "hero": {
      "title": "01 · 三项任务",
      "points": [
        "三段视频均为成功试验。锤子和灯泡各成功 10 次，螺丝刀成功 5 次，每项测试 10 次。",
        "螺丝刀选用第 5 次试验。点击特写可从正面和腕部同时观察拧紧过程。"
      ]
    },
    "motivations": {
      "title": "03 · 从语言指令到手指动作",
      "points": [
        "智能体提出“让螺丝刀尖朝下”的要求。接口选出当前抓握下最有可能到达并保持的目标位姿，手内控制器协调手指完成转动。",
        "这三项任务在接触前都要调整工具姿态，接触后锤子由手臂敲击，灯泡和螺丝刀则继续在手内旋转。"
      ]
    },
    "method": {
      "title": "04 · 系统架构",
      "points": [
        "Planner 根据任务描述和初始场景制定整体计划。Executor 参考计划，结合实时观测决定下一步动作。",
        "以刀尖朝下为例，接口把指令转换为候选位姿，排除碰撞，再按可达性选择目标。",
        "各工具单独训练控制器，部署时只需物体目标位姿。可达性损失的梯度只更新评分器。"
      ]
    },
    "comparisons": {
      "title": "02 · HexaShell、AGP 与 AgentDexter 的视频对比",
      "points": [
        "螺丝刀任务中，HexaShell 和 AGP 在展示的试验中均超时，AgentDexter 第 5 次试验成功。",
        "灯泡任务中，HexaShell 第 2 次试验未能转满一圈，十次中成功五次。AGP 和 AgentDexter 均成功十次。",
        "锤子要用平击面击中钉帽。"
      ]
    },
    "results": {
      "title": "05 · 任务成功率与效率",
      "points": [
        "论文表 I 中，HexaShell（DexJoCo-X）成功 15/30，AGP 成功 19/30，AgentDexter without Planner 成功 20/30，AgentDexter 成功 25/30。",
        "AgentDexter 相对 AGP 总 token 用量减少 84.0%，统计包括重复读取的上下文。",
        "拧螺丝时，AgentDexter 成功 5/10，其余三种方法均为 0/10。"
      ]
    },
    "ablations": {
      "title": "06 · 规划与手内控制消融",
      "points": [
        "两个版本使用相同的 Executor 和手内控制器。这里比较的是启用和关闭规划与重规划时的表现。每组展示两次独立试验，留意拿起工具后，是手腕转，还是工具在指间转。",
        "加入可达性引导的局部采样后，位姿到达并保持的成功率从 77.3% 提高到 90.4%。",
        "切换任务并拖动进度条，观察十次试验中机械臂扫过的区域，颜色越深表示经过这里的试验越多。"
      ]
    },
    "bibtex": {
      "title": "07 · 总结与讨论",
      "points": [
        "通过目标位姿连接语言推理与手内控制。后续需要考察真机迁移、触觉反馈和未见工具。"
      ]
    }
  };
  const hud = document.createElement("div");
  hud.className = "presenter";
  hud.lang = "zh";
  hud.innerHTML = '<button id="prevSlideBtn" hidden>上一页</button><span hidden></span>' +
    '<button id="nextSlideBtn" hidden>下一页</button><button id="toggleNotesBtn" aria-pressed="false">讲解提纲 N</button>' +
    '<button id="togglePresentBtn" aria-pressed="false">演讲模式 P</button>';
  const drawer = document.createElement("aside");
  drawer.className = "notes-drawer";
  drawer.lang = "zh";
  drawer.hidden = true;
  document.body.append(hud, drawer);
  const notes = one("#toggleNotesBtn");
  const present = one("#togglePresentBtn");
  const prev = one("#prevSlideBtn");
  const next = one("#nextSlideBtn");
  const counter = one("span", hud);
  const step = delta => sections[current + delta]?.scrollIntoView();
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  notes.onclick = () => {
    drawer.hidden = !drawer.hidden;
    notes.setAttribute("aria-pressed", String(!drawer.hidden));
  };
  present.onclick = () => {
    const on = document.body.classList.toggle("presenter-mode");
    present.setAttribute("aria-pressed", String(on));
    prev.hidden = next.hidden = counter.hidden = !on;
  };
  document.addEventListener("keydown", e => {
    if (lightbox.open || e.altKey || e.ctrlKey || e.metaKey || e.target.matches("input,textarea,[role=tab]")) return;
    if (e.key.toLowerCase() === "n") notes.click();
    if (e.key.toLowerCase() === "p") present.click();
    if (!document.body.classList.contains("presenter-mode")) return;
    if (["ArrowLeft", "PageUp", "ArrowRight", "PageDown"].includes(e.key)) {
      e.preventDefault();
      step(["ArrowRight", "PageDown"].includes(e.key) ? 1 : -1);
    }
  });
  return index => {
    const data = speakerNotes[sections[index].id];
    counter.textContent = (index + 1) + " / " + sections.length;
    drawer.innerHTML = "<h3>" + data.title + "</h3>" + data.points.map(p => "<p>" + p + "</p>").join("");
  };
}
