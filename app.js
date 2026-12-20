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

// Full trials already run at triple simulation speed. Other clips use their own timeline.
const trialEncodingSpeed = 3;
const playbackSpeed = 3;
function configurePlayback(video, encodedSpeed = 1) {
  video.defaultPlaybackRate = video.playbackRate = playbackSpeed / encodedSpeed;
  video.setAttribute("controlslist", "noplaybackrate");
}

class VideoGroup {
  constructor(root) {
    this.root = root;
    this.videos = all("video", root);
    this.toggle = one(".play-toggle", root);
    this.slider = one(".sync-controls input[type=range]", root);
    this.time = one(".time", root);
    this.playing = !motion.matches;
    this.visible = false;
    this.offset = 0;
    this.lastTime = 0;
    this.dragging = false;
    this.timeScale = root.dataset.player === "planner" ? 1 : trialEncodingSpeed;
    this.slider.title = this.timeScale === 1 ? "Replay time" : "Simulation time. Shorter clips loop within the longest trial.";

    for (const video of this.videos) {
      configurePlayback(video, trialEncodingSpeed);
      video.loop = true;
      video.addEventListener("loadedmetadata", () => this.setClock());
      video.addEventListener("timeupdate", () => {
        if (video === this.leader && !this.dragging) this.tick();
      });
      video.addEventListener("error", () => {
        video.controls = true;
        this.setClock();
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
    this.slider.oninput = () => this.seek(Number(this.slider.value) / 1000);
    this.slider.onlostpointercapture = () => {
      this.dragging = false;
      this.update();
    };
    this.setClock();
    this.update();
  }

  setClock() {
    this.active = this.videos.filter(v => !v.closest("[hidden]"));
    const loaded = this.active.filter(v => v.duration > 0 && !v.error);
    const previous = this.leader;
    this.leader = loaded.reduce((a, b) => a && a.duration >= b.duration ? a : b, null);
    if (previous !== this.leader) {
      this.lastTime = 0;
      this.offset = 0;
    }
    this.slider.disabled = !this.leader;
    this.tick();
  }

  // Use one media clock, so a slower render or background tab can't advance the UI.
  tick() {
    if (!this.leader) return;
    const {currentTime, duration} = this.leader;
    // A natural wrap of the longest trial must not cut a shorter trial in half.
    if (this.lastTime > duration * .75 && currentTime < duration * .25) this.offset += duration;
    this.lastTime = currentTime;
    const fraction = currentTime / duration;
    this.slider.value = Math.round(fraction * 1000);
    this.slider.style.setProperty("--fill", fraction * 100 + "%");
    const label = clock(currentTime * this.timeScale) + " / " + clock(duration * this.timeScale);
    this.time.textContent = label;
    this.slider.setAttribute("aria-valuetext", label);
    if (this.leader.paused || this.leader.seeking) return;
    for (const v of this.active) {
      if (v === this.leader || !v.duration || v.seeking || v.paused) continue;
      const expected = (this.offset + currentTime) % v.duration;
      if (Math.abs(v.currentTime - expected) > .15) v.currentTime = expected;
    }
  }

  seek(fraction) {
    if (!this.leader) return;
    const duration = this.leader.duration;
    const t = fraction * duration;
    const atEnd = fraction === 1;
    this.offset = 0;
    this.lastTime = 0;
    for (const v of this.active) {
      if (!v.duration) continue;
      v.currentTime = atEnd && v.duration === duration ? v.duration - .01 : t % v.duration;
    }
    this.tick();
  }

  update() {
    const canPlay = this.visible && this.playing && !this.dragging && !lightbox.open && !document.hidden;
    const action = this.playing ? "pause" : "play";
    this.toggle.dataset.action = action;
    this.toggle.title = this.playing ? "Pause" : "Play";
    this.toggle.setAttribute("aria-label", this.toggle.title);
    one("use", this.toggle).setAttribute("href", "#i-" + action);
    for (const v of this.videos) {
      if (!canPlay || !this.active.includes(v)) {
        v.pause();
        continue;
      }
      if (v.error) v.load();
      if (v.paused) v.play().catch(error => {
        if (error.name === "NotAllowedError" && this.playing) {
          this.playing = false;
          this.update();
        }
      });
    }
  }
}

const theater = one("#comparisons");
const players = all("[data-player]").map(el => new VideoGroup(el));
const refreshPlayers = () => players.forEach(player => player.update());
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const player = players.find(item => item.root === entry.target);
    player.visible = player.root.dataset.player === "planner" ? entry.intersectionRatio >= .5 : entry.isIntersecting;
    player.update();
  }
}, {threshold: [0, .5]});
players.forEach(player => observer.observe(player.root));
document.addEventListener("visibilitychange", refreshPlayers);
window.addEventListener("pageshow", refreshPlayers);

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
reelTabs.forEach((button, i) => {
  button.onclick = () => {
    if (button.getAttribute("aria-pressed") !== "true") teaser.seek(0);
    reel.scrollTo({left: i * reel.clientWidth, behavior: motion.matches ? "instant" : "smooth"});
  };
});
reel.addEventListener("scroll", () => {
  const current = Math.round(reel.scrollLeft / reel.clientWidth);
  reelTabs.forEach((tab, i) => tab.setAttribute("aria-pressed", i === current));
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
  comparison.setClock();
  comparison.seek(0);
  comparison.update();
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
function showMedia(media, title, encodedSpeed = 1) {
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
    configurePlayback(media, encodedSpeed);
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
    text: "System 0 predicts which poses the hand can reach and hold. Once the interface selects a target, this controller coordinates the fingers to turn the screwdriver while keeping it secure."}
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
    video.poster = detail ? "assets/posters/screw_run05_closeup.webp" : source.poster;
    video.src = detail || source.src;
    const label = detail ? "AgentDexter · Final tightening" : source.getAttribute("aria-label");
    const goals = !detail && one(".agent-goal", button.parentElement);
    if (goals) video.currentTime = source.currentTime;
    showMedia(video, label, detail ? 1 : trialEncodingSpeed);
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
  {task: "Hammer", trials: 10, wins: [9, 10, 10], rotation: [266.4, 220.9, 205.4], tokens: [1216, 242, 405]},
  {task: "Light bulb", trials: 10, wins: [10, 10, 10], rotation: [1016.2, 379.9, 174.6], tokens: [2499, 444, 298]},
  {task: "Screwdriver", trials: 10, wins: [0, 0, 5], rotation: [1316.3, 1215.3, 429.1], tokens: [12777, 4362, 1934]},
  {task: "Overall", trials: 30, wins: [19, 20, 25], rotation: [866.3, 605.4, 269.7], tokens: [5497, 1682, 879]}
];
const labels = all(".legend span").map(span => span.textContent);
const axes = {success: 100, rotation: 1400, tokens: 14000};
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
const choiceCaption = one(".choice-caption");
const choiceCaptions = {
  screwdriver: "With the Planner, the fingers point the tip down before the arm approaches the bolt. AgentDexter tightened the bolt in 5 of 10 trials with the Planner and 0 of 10 without it.",
  bulb: "Both versions installed the bulb every time. The fingers turned the bulb before contact in 10 of 10 trials with the Planner and 1 of 10 without it.",
  hammer: "The arm delivers the strike in both trials. Watch how the flat face of the hammer turns downward before the swing."
};
const choiceSources = {
  screwdriver: [
    ["assets/videos/choice-screwdriver-motion.mp4", "assets/posters/choice-screwdriver-motion.webp"],
    ["assets/videos/choice-screwdriver-motion-mobile.mp4", "assets/posters/choice-screwdriver-motion-mobile.webp"]
  ],
  bulb: [
    ["assets/videos/choice-bulb-motion.mp4", "assets/posters/choice-bulb-motion.webp"],
    ["assets/videos/choice-bulb-motion-mobile.mp4", "assets/posters/choice-bulb-motion-mobile.webp"]
  ],
  hammer: [
    ["assets/videos/choice-hammer-motion.mp4", "assets/posters/choice-hammer-motion.webp"],
    ["assets/videos/choice-hammer-motion-mobile.mp4", "assets/posters/choice-hammer-motion-mobile.webp"]
  ]
};
let currentChoice = choiceTabs[0];
function loadChoice(tab, position = 0) {
  currentChoice = tab;
  choiceTabs.forEach(button => button.setAttribute("aria-pressed", button === tab));
  const task = tab.dataset.choice;
  choiceCaption.textContent = choiceCaptions[task];
  const [src, poster] = choiceSources[task][Number(stacked.matches)];
  choiceButton.setAttribute("aria-label", "Enlarge the " + tab.textContent.toLowerCase() + " comparison of wrist and finger motion after pickup");
  choiceVideo.poster = poster;
  choiceVideo.src = src;
  choiceVideo.load();
  if (position) choiceVideo.currentTime = position;
  choicePlayer.setClock();
  choicePlayer.update();
}
choiceTabs.forEach(button => {
  button.onclick = () => {
    if (button !== currentChoice) loadChoice(button);
  };
});
stacked.addEventListener("change", () => loadChoice(currentChoice, choiceVideo.currentTime));
one('[data-action="split"]').onclick = () => {
  choiceVideo.currentTime = Number(currentChoice.dataset.split) - .3;
  choicePlayer.playing = true;
  choicePlayer.update();
};
choiceButton.onclick = () => {
  const enlarged = choiceVideo.cloneNode();
  enlarged.removeAttribute("aria-hidden");
  enlarged.muted = enlarged.controls = true;
  enlarged.currentTime = choiceVideo.currentTime;
  showMedia(enlarged, currentChoice.textContent + " · AgentDexter without and with the Planner", trialEncodingSpeed);
};
motion.addEventListener("change", () => {
  choicePlayer.playing = !motion.matches;
  choicePlayer.update();
});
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
let graspInView = false;

const graspClips = examples.map(({name, command, scores, drops, poster, src}) => {
  const line = document.createElement("div");
  line.className = "grasp-row";
  line.setAttribute("role", "row");
  const outcomes = ["Missed target", drops ? "Dropped" : "Held briefly", "Success"];
  line.innerHTML = `
    <div class="grasp-start" role="rowheader"><strong>${name}</strong><span>“${command}”</span></div>
    <div class="mobile-methods" aria-hidden="true">${variants.map(label => `<span>${label}</span>`).join("")}</div>
    <button type="button" class="grasp-replay" aria-label="Watch ${name.toLowerCase()} comparison at full size">
      <video width="1344" height="336" muted loop playsinline preload="none" poster="${poster}" src="${src}" aria-hidden="true"></video>
    </button>
    ${scores.map((value, i) => `<div class="grasp-cell" role="cell">
      <strong class="outcome ${i === 2 ? "success" : i === 1 && drops ? "dropped" : "failed"}">${outcomes[i]}</strong>
      <span class="grasp-score"><b>${value}/8</b> successful</span>
    </div>`).join("")}`;
  grasp.append(line);
  const clip = one("video", line);
  configurePlayback(clip);
  one(".grasp-replay", line).onclick = () => {
    const enlarged = clip.cloneNode();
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
  const active = graspPlaying && graspInView && !document.hidden && !lightbox.open;
  one("use", playGrasp).setAttribute("href", graspPlaying ? "#i-pause" : "#i-play");
  one("span", playGrasp).textContent = graspPlaying ? "Pause replays" : "Play replays";
  for (const clip of graspClips) {
    if (!active) clip.pause();
    else if (clip.paused) clip.play().catch(error => {
      if (error.name !== "NotAllowedError" || !graspPlaying) return;
      graspPlaying = false;
      scheduleGrasp();
    });
  }
}
playGrasp.onclick = () => {
  graspPlaying = !graspPlaying;
  scheduleGrasp();
};
new IntersectionObserver(([entry]) => {
  graspInView = entry.isIntersecting;
  scheduleGrasp();
}).observe(grasp);
document.addEventListener("visibilitychange", scheduleGrasp);
lightbox.addEventListener("close", scheduleGrasp);
motion.addEventListener("change", () => {
  graspPlaying = !motion.matches;
  scheduleGrasp();
});
scheduleGrasp();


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
    bulb: ["assets/workspace/bulb.bin", [0.528, 0.340, 0.256], "51.5%", "installing the bulb"],
    screwdriver: ["assets/workspace/screwdriver.bin", [0.472, 0.598, 0.339], "28.1%", "tightening the screw"],
    hammer: ["assets/workspace/hammer.bin", [0.215, 0.193, 0.187], "13.0%", "hammering the nail"]
  };
  const root = one(".area-view");
  const tabs = all("[data-area]");
  const controls = one(".study-controls", root);
  const slider = one("input", controls);
  const toggle = one(".play-toggle", controls);
  const last = Number(slider.max);
  const width = 539, height = 460;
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
      <span class="area-value"></span><div class="area-bar"></div>`;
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

  // Each time bin holds horizontal runs, packed as length (14 bits) and
  // pixel offset (18 bits). Adding or removing runs also supports scrubbing.
  function unpack(data) {
    const words = new Uint32Array(data);
    let i = 0;
    return maps.map(() => Array.from({length: last + 1}, () => {
      const size = words[i++];
      const runs = words.subarray(i, i + size);
      i += size;
      return runs;
    }));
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
          const offset = run & 0x3ffff, length = run >>> 18;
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
    const [url, values, reduction, activity] = tasks[key];
    tabs.forEach(button => button.setAttribute("aria-pressed", button === tab));
    one(".area-summary").innerHTML = `When ${activity}, AgentDexter sweeps <strong>${reduction} less area</strong> than Pure AGP on average over ten trials.`;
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
        "智能体提出“让螺丝刀尖朝下”的要求。接口选出手能到达并保持的目标位姿，底层控制器 System 0 协调各根手指完成转动。",
        "这三项任务在接触前都要调整工具姿态，接触后锤子由手臂敲击，灯泡和螺丝刀则继续在手内旋转。"
      ]
    },
    "method": {
      "title": "04 · 系统架构",
      "points": [
        "Planner 先规划臂手动作，Executor 根据观测执行。",
        "以刀尖朝下为例，接口把指令转换为候选位姿，排除碰撞，再按可达性选择目标。",
        "各工具单独训练控制器，部署时只需物体目标位姿。可达性评分头的梯度不回传到策略。"
      ]
    },
    "comparisons": {
      "title": "02 · 三种方法的视频对比",
      "points": [
        "螺丝刀第 5 次试验成功拧紧螺栓。",
        "灯泡三组都完成了任务，重点看手腕和手指如何分担旋转。",
        "锤子要用平击面击中钉帽。"
      ]
    },
    "results": {
      "title": "05 · 任务成功率与效率",
      "points": [
        "论文表 I 中，Pure AGP 成功 19/30，无 Planner 成功 20/30，AgentDexter 成功 25/30。",
        "AgentDexter 相对 Pure AGP 总 token 用量减少 84.0%，统计包括重复读取的上下文。",
        "灯泡任务中，一条旋转指令平均覆盖 305 个底层控制步。"
      ]
    },
    "ablations": {
      "title": "06 · 规划与手内控制消融",
      "points": [
        "两个版本都能调用同一个手内控制器。Planner 会提前安排何时用手臂、何时用手指。每组展示两次独立试验，留意拿起工具后，是手腕转，还是工具在指间转。",
        "加入可达性筛选后，保持成功率从 77.3% 提高到 90.4%。",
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
