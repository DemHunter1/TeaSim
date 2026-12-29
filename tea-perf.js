// TEA browser diagnostics. Opt in with ?perf=1. No data leaves the browser.
(() => {
  "use strict";
  const enabled = new URLSearchParams(location.search).get("perf") === "1";
  const deep = new URLSearchParams(location.search).get("deep") === "1";
  const originalLog = console.log.bind(console);
  const events = [], spikes = [], recentFrames = [], startup = [];
  const MAX_EVENTS = 2200, MAX_SPIKES = 100;
  const actualDpr = devicePixelRatio;
  let build = "unknown", phase = "page startup", hidden = document.hidden;
  let lastFrame = 0, previousConsoleSpike = -Infinity, frameCount = 0;
  let slowest = 0, total = 0, glCalls = null;
  const pullStats = [];
  let activePull = null;
  const round = n => Math.round(n * 10) / 10;
  const clock = () => performance.now();
  const capped = (a, x, max) => { a.push(x); if (a.length > max) a.shift(); };
  const clean = s => String(s).replace(/https?:\/\/[^\s"'<>]+|wss?:\/\/[^\s"'<>]+/gi, "[url]").slice(0, 240);
  const record = (type, details = {}, time = clock()) => {
    const row = { ms: round(time), type, ...details };
    capped(events, row, MAX_EVENTS);
    if (type === "span" || type === "resource") capped(startup, row, 60);
  };
  function mark(name, data = {}) {
    if (enabled) record("mark", { name, ...data });
  }
  function setPhase(name) {
    phase = name;
    mark("phase", { name });
  }
  function timed(name, start, details = {}) {
    if (enabled) record("span", { name, durationMs: round(clock() - start), ...details }, start);
  }

  function engineLine(kind, args) {
    const line = args.map(x => String(x)).join(" ");
    if (!enabled) {
      (kind === "error" ? console.error : console.log)(...args);
      return;
    }
    // Preserve diagnostic names and cast/status names only. Avoid storing chat,
    // connection URLs, full event payloads or player identifiers.
    const event = line.match(/^\[([\d.]+)\]\s+event\s*:\s*([\w-]+)/);
    if (event) {
      if (/^(mouse|target_changed|hp_changed|mp_changed|position_changed)$/.test(event[2])) return;
      const safeName = line.match(/"(?:name|status_name|cast_name)"\s*:\s*&?"([^"]{1,70})"/);
      record("game-event", { gameMs: round(Number(event[1]) * 1000), name: event[2],
        ...(safeName ? { detail: clean(safeName[1]) } : {}) });
      return; // no console flood during a pull
    }
    if (/^FRAME\s/.test(line)) {
      record("engine-frame", { detail: clean(line) });
      return;
    }
    if (/^LOAD\s/.test(line)) {
      const m = line.match(/^LOAD\s+(\d+)\s+(\d+)\s+(\d+)/);
      if (m) {
        setPhase("loading pull");
        activePull = {pull:+m[1], encounter:+m[2], loadMs:round(clock()), readyMs:null, endMs:null, loadingSpikes:0, gameplaySpikes:0, worstLoadMs:0, worstGameplayMs:0, worstGameplay:[], gameFrames:0, gameFrameMs:0, gameOver55Budget:0, gameHistogram:new Uint32Array(1001)};
        capped(pullStats,activePull,30);
        record("pull-load", { pull: +m[1], encounter: +m[2], seed: +m[3] });
      }
    } else if (/^START\s/.test(line)) {
      setPhase("pull running");
      if (activePull) activePull.readyMs=round(clock());
      record("pull-start", { detail: clean(line) });
    } else if (/^PERF_LOBBY\s/.test(line)) {
      if (activePull && activePull.endMs === null) { activePull.endMs=round(clock()); record("pull-abandoned",{pull:activePull.pull}); }
      activePull=null;
      setPhase("lobby ready");
    } else if (/^FINISH\s/.test(line)) {
      setPhase("pull finished");
      if (activePull) activePull.endMs=round(clock());
      record("pull-finish");
    } else if (/^(MODEL|BOSS|DECK|GRAPHICS|PAUSE|HUD WIDTH|PERF_STAGE)\b/.test(line)) {
      record("engine-marker", { detail: clean(line) });
    } else if (kind === "error") {
      record("engine-error", { detail: clean(line) });
    }
    // Keep standard engine output available for debugging, excluding verbose events.
    (kind === "error" ? console.error : console.log)(...args);
  }
  function observe(type, callback) {
    try {
      if (!(PerformanceObserver.supportedEntryTypes || []).includes(type)) return false;
      new PerformanceObserver(list => list.getEntries().forEach(callback)).observe({type, buffered: true});
      return true;
    } catch (_) { return false; }
  }
  const support = {deepGLTiming:deep};
  if (enabled) {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(timestamp => {
      const start = clock(), previous = glCalls;
      const counts = Object.create(null);
      glCalls = counts;
      try { callback(timestamp); }
      finally {
        glCalls = previous;
        const durationMs = clock() - start;
        if (durationMs >= 12 || Object.values(counts).some(v => v.ms >= 2)) {
          const gl = Object.entries(counts).map(([name, v]) => ({
            name, count: v.count, cpuMs: round(v.ms), maxMs: round(v.max), ...(v.countOnly ? {countOnly:true} : {}), ...(v.variants ? {programVariants:[...v.variants]} : {}), ...(v.texSizes ? {texSizes:v.texSizes} : {})
          }));
          record("raf-work", { durationMs: round(durationMs), gl }, start);
        }
      }
    });

    // Focus on expensive upload/compile calls. Avoid per-draw hooks and any
    // forced GPU synchronization (readPixels, finish, synchronous GPU queries).
    const methods = [
      "compileShader", "linkProgram", "getShaderInfoLog", "getProgramInfoLog", "getProgramParameter", "getShaderParameter", "getUniformLocation", "getActiveUniform", "getActiveAttrib", "getAttribLocation",
      "texImage2D", "texSubImage2D", "texStorage2D", "texImage3D", "texSubImage3D",
      "compressedTexImage2D", "compressedTexSubImage2D", "generateMipmap",
      "bufferData", "bufferSubData", "renderbufferStorage", "renderbufferStorageMultisample",
      "finish", "readPixels", "getBufferSubData", "clientWaitSync"
    ];
    // Track program signatures without readbacks, queries, or shader source in reports.
    const shaderTags=new WeakMap(), programTags=new WeakMap();
    const untimed=new Set(["getUniformLocation","getActiveUniform","getActiveAttrib","getAttribLocation","texImage2D","texSubImage2D","texImage3D","texSubImage3D","bufferData","bufferSubData"]);
    methods.push("shaderSource","attachShader");
    function tagShader(src){
      if(typeof src!=="string")return "unknown";
      let h=2166136261;const step=Math.max(1,Math.floor(src.length/1024));
      for(let i=0;i<src.length;i+=step)h=Math.imul(h^src.charCodeAt(i),16777619);
      const defs=(src.slice(0,8192).match(/^\s*#define\s+[A-Z][A-Z0-9_]+/gm)||[]).slice(0,12).map(x=>x.trim().split(/\s+/).pop());
      return (h>>>0).toString(16)+":"+src.length+":"+defs.join(",");
    }
    const patched = new Set();
    for (const ctor of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!ctor) continue;
      for (const name of methods) {
        let owner = ctor.prototype;
        while (owner && !Object.prototype.hasOwnProperty.call(owner, name)) owner = Object.getPrototypeOf(owner);
        if (!owner) continue;
        const key = Object.getOwnPropertyDescriptor(owner, name);
        if (!key || typeof key.value !== "function" || patched.has(key.value)) continue;
        const fn = key.value;
        const wrapped = function (...args) {
          if(name==="shaderSource"){
            const result=fn.apply(this,args);if(args[0])shaderTags.set(args[0],tagShader(args[1]));return result;
          }
          if(name==="attachShader"){
            const result=fn.apply(this,args);if(args[0]&&args[1]){let tags=programTags.get(args[0]);if(!tags){tags=new Set();programTags.set(args[0],tags);}tags.add(shaderTags.get(args[1])||"unknown");}return result;
          }
          if(!deep&&untimed.has(name)){
            if(glCalls){const v=glCalls[name]||(glCalls[name]={count:0,ms:0,max:0,countOnly:true});v.count++;if(name==="texImage2D"){const ts=v.texSizes||(v.texSizes={});const k=args.length>=9?args[3]+"x"+args[4]:(args[5]?(args[5].width||args[5].videoWidth||"?")+"x"+(args[5].height||args[5].videoHeight||"?"):"other");ts[k]=(ts[k]||0)+1;}}
            return fn.apply(this,args);
          }
          const start = clock();
          try { return fn.apply(this, args); }
          finally {
            const ms = clock() - start;
            if (glCalls) {
              const v = glCalls[name] || (glCalls[name] = { count: 0, ms: 0, max: 0 });
              v.count++; v.ms += ms; v.max = Math.max(ms, v.max);
              if(ms>=5&&(name==="getProgramParameter"||name==="linkProgram")&&args[0]){
                const tags=programTags.get(args[0]);if(tags){v.variants=v.variants||new Set();for(const tag of tags)if(v.variants.size<16)v.variants.add(tag);}
              }
            } else if (ms >= 2) {
              record("gl-work", { name, durationMs: round(ms) }, start);
            }
          }
        };
        try { Object.defineProperty(owner, name, { ...key, value: wrapped }); patched.add(fn); patched.add(wrapped); }
        catch (_) {}
      }
    }
    support.glCalls = patched.size / 2;

    support.longTask = observe("longtask", e => record("long-task", {
      durationMs: round(e.duration), name: e.name
    }, e.startTime));
    support.longAnimationFrame = observe("long-animation-frame", e => record("long-animation-frame", {
      durationMs: round(e.duration), blockingMs: round(e.blockingDuration || 0),
      scripts: (e.scripts || []).slice(0, 6).map(s => ({
        source: s.sourceURL ? s.sourceURL.split("/").pop().split("?")[0] : "",
        function: clean(s.sourceFunctionName || ""), durationMs: round(s.duration),
        layoutMs: round(s.forcedStyleAndLayoutDuration || 0)
      }))
    }, e.startTime));
    support.resource = observe("resource", e => {
      if (!/^(fetch|xmlhttprequest|script|other|img)$/.test(e.initiatorType)) return;
      record("resource", { name: e.name.split("/").pop().split("?")[0].slice(0, 100),
        durationMs: round(e.duration), transferBytes: e.transferSize,
        decodedBytes: e.decodedBodySize, responseMs: round(e.responseEnd - e.responseStart)
      }, e.startTime);
    });
    document.addEventListener("visibilitychange", () => {
      hidden = document.hidden;
      lastFrame = 0;
      record("visibility", { hidden });
    });
    window.addEventListener("resize", () => record("resize", { width: innerWidth, height: innerHeight }));
    document.addEventListener("webglcontextlost", () => mark("webgl context lost"), true);
    document.addEventListener("webglcontextrestored", () => mark("webgl context restored"), true);
    window.addEventListener("error", e => record("browser-error", { detail: clean(e.message || "resource error") }));
    window.addEventListener("unhandledrejection", e => record("promise-error", { detail: clean(e.reason) }));

    // Observe incoming WebSocket cadence, not message bodies. A receive gap may
    // mean server/network delay or a blocked browser main thread; it is not RTT.
    if (window.WebSocket) {
      const Native = window.WebSocket;
      window.WebSocket = new Proxy(Native, { construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget);
        let last = 0, rapid = 0;
        socket.addEventListener("open", () => { last = 0; rapid = 0; mark("websocket open"); });
        socket.addEventListener("message", () => {
          const now = clock(), gap = now - last;
          if (last && gap > 250 && rapid >= 5 && !hidden && phase === "pull running") {
            record("socket-receive-gap", { gapMs: round(gap) }, last);
          }
          rapid = last && gap < 125 ? Math.min(rapid + 1, 20) : 0;
          last = now;
        });
        socket.addEventListener("close", e => mark("websocket closed", { code: e.code }));
        socket.addEventListener("error", () => mark("websocket error"));
        return socket;
      } });
    }

    function frame(timestamp) {
      if (lastFrame && !hidden) {
        const ms = timestamp - lastFrame;
        frameCount++; total += ms; slowest = Math.max(slowest, ms);
        if(activePull && phase==="pull running" && ms>0){activePull.gameFrames++;activePull.gameFrameMs+=ms;if(ms>1000/55)activePull.gameOver55Budget++;activePull.gameHistogram[Math.min(1000,Math.ceil(ms))]++;}
        capped(recentFrames, ms, 90);
        const baseline = ms >= 34 && recentFrames.length >= 15 ? [...recentFrames].sort((a,b) => a-b)[Math.floor(recentFrames.length / 2)] : 16.7;
        if (ms >= Math.max(34, baseline * 1.8)) {
          const spike = { startMs: round(lastFrame), endMs: round(timestamp), gapMs: round(ms), baselineMs: round(baseline), phase };
          if (activePull && (phase==="loading pull" || phase==="pull running")) {
            spike.pull=activePull.pull;
            spike.encounter=activePull.encounter;
            if (phase==="loading pull") {
              activePull.loadingSpikes++;
              activePull.worstLoadMs=Math.max(activePull.worstLoadMs,spike.gapMs);
            } else {
              activePull.gameplaySpikes++;
              activePull.worstGameplayMs=Math.max(activePull.worstGameplayMs,spike.gapMs);
              activePull.worstGameplay.push({gapMs:spike.gapMs,t:round((timestamp-activePull.readyMs)/1000)});
              activePull.worstGameplay.sort((a,b)=>b.gapMs-a.gapMs);
              activePull.worstGameplay.length=Math.min(activePull.worstGameplay.length,5);
            }
          }
          capped(spikes, spike, MAX_SPIKES);
          setTimeout(() => { spike.context = evidenceFor(spike, events.slice().sort((a,b) => a.ms-b.ms)); }, 160);
          if (clock() - previousConsoleSpike >= 1000) {
            originalLog("[TEA PERF] Frame spike " + spike.gapMs + " ms | " + phase + " | Copy Lag Report or TEAPerf.report()");
            previousConsoleSpike = clock();
          }
        }
      }
      lastFrame = hidden ? 0 : timestamp;
      raf(frame);
    }
    raf(frame);
    originalLog("[TEA PERF] Recording enabled. Use Copy Lag Report, TEAPerf.report(), or copy(TEAPerf.report()) in DevTools.");
  }

  function evidenceFor(spike, context) {
      const near = context.filter(e => e.ms <= spike.endMs + 100 &&
        e.ms + (e.durationMs || e.gapMs || 0) >= spike.startMs - 600);
      const work = near.filter(e => e.type === "raf-work" || e.type === "gl-work")
        .filter(e => e.ms <= spike.endMs && e.ms + e.durationMs >= spike.startMs);
      const gl = work.flatMap(e => e.gl || (e.type === "gl-work" ? [{name:e.name,cpuMs:e.durationMs}] : []))
        .sort((a,b) => b.cpuMs-a.cpuMs).slice(0, 5);
      const slow = work.sort((a,b) => b.durationMs-a.durationMs)[0];
      return {
          longestCallbackMs: slow?.durationMs ?? null,
          slowWebGLCalls: gl,
          nearbyEvents: near.filter(e => e.type !== "raf-work" && e.type !== "gl-work").slice(-24)
      };
  }
  function report() {
    const context = events.slice().sort((a,b) => a.ms-b.ms);
    const ranked = spikes.slice().sort((a,b) => b.gapMs-a.gapMs).slice(0, 15)
      .map(({context: captured, ...spike}) => ({...spike, evidence: captured || evidenceFor(spike, context)}));
    const gameplayRanked = pullStats.flatMap(p=>spikes.filter(s=>s.pull===p.pull&&s.phase==="pull running").sort((a,b)=>b.gapMs-a.gapMs).slice(0,3)).map(({context: captured,...s})=>({...s,evidence:captured||evidenceFor(s,context)}));
    const gameplayPulls=pullStats.map(({gameHistogram,gameFrames,gameFrameMs,gameOver55Budget,...p})=>{const quantile=q=>{if(!gameFrames)return null;let sum=0;for(let i=0;i<gameHistogram.length;i++){sum+=gameHistogram[i];if(sum>=gameFrames*q)return i;}return 1000;};return {...p,loadDurationMs:p.readyMs===null?null:round(p.readyMs-p.loadMs),gameFrames,gameplayFps:gameFrameMs?round(1000*gameFrames/gameFrameMs):null,p95FrameMs:quantile(.95),p99FrameMs:quantile(.99),framesOver55Budget:gameOver55Budget,percentOver55Budget:gameFrames?round(100*gameOver55Budget/gameFrames):null};});
    return JSON.stringify({
      format: "TEA-PERF/3", enabled, build, phase,
      browser: navigator.userAgent, screen: { width: innerWidth, height: innerHeight, actualDpr },
      canvas: { width: document.querySelector("canvas")?.width, height: document.querySelector("canvas")?.height },
      graphics: window.TEAGraphicsInfo || null,
      sceneOnDemand: !!window.TEASceneOnDemand,
      support, capturedSeconds: round(clock()/1000), frames: frameCount,
      averageFps: total ? round(1000 * frameCount/total) : null,
      worstFrameMs: round(slowest), spikesRetained: spikes.length,
      worstSpikes: ranked,
      worstGameplaySpikes: gameplayRanked,
      pulls: gameplayPulls,
      recentEngineFrames: context.filter(e => e.type === "engine-frame").slice(-15),
      startup: startup.slice(-40),
      recentEvents: context.filter(e => !["raf-work","gl-work","engine-frame"].includes(e.type)).slice(-45)
    }, null, 2);
  }
  function reset() { events.length = spikes.length = recentFrames.length = startup.length = 0; frameCount = total = slowest = lastFrame = 0; pullStats.length=0; activePull=null; }
  window.TEAPerf = {
    enabled, args: enabled ? ["--", "--profile", "--verbose-events"] : [],
    mark, phase: setPhase, timed, setBuild: value => { build = value; },
    onPrint: (...a) => engineLine("log", a),
    onPrintError: (...a) => engineLine("error", a),
    report, reset,
    help: () => originalLog("Use copy(TEAPerf.report()) or Copy Lag Report. TEAPerf.reset() clears existing samples.")
  };
})();
