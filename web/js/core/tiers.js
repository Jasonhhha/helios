// Four energy states. Every number here is a target the conductor eases
// toward, so a tier change always reads as a continuous change of pressure.
//
//   calm     — after a session: sealed crystal, slow breath, a cold ember
//   run      — working: clean white light, steady
//   overload — working hard: the light turns to tungsten, the stone parts along its cracks
//   rampage  — past the limit: red, the pieces thrown apart, bursts
//
// The colour belongs to the light only. The glass stays clear and the room
// stays neutral, so a tier is read from what the core's light falls on.
export const TIERS = {
  calm: {
    energy: [0.56, 0.70, 1.0],   // linear RGB of the core light
    power: 0.30,                 // how much light the core gives (sets its lamp)
    heart: 0.42,                 // core surface brightness
    agitation: 0.0,              // core surface turbulence
    corona: 0.5,                // glare size
    rays: 0.0,
    spin: 0.10,                  // rad/s about the long axis
    wobble: 0.02,
    open: 0.0,                   // how far the stone has parted along its cracks
    breath: 0.0015, breathRate: 1.05,
    jitter: 0.0,
    disorder: 0.0,                // pieces drift and turn out of formation
    flow: 0.25,                  // speed of the light going out along the tracery
    vein: 0.28,
    arcs: 0.0, arcJag: 0.2,
    eject: 0.0, rise: 0.02, swirl: 0.05, motes: 0.10,
    runeBeat: 7.0,               // seconds between glyph changes
    ringSpin: 0.03,
    bloom: 0.8, aberration: 0.0, shake: 0.0,
  },
  run: {
    energy: [0.66, 0.86, 1.0],
    power: 0.85,
    heart: 1.0,
    agitation: 0.18,
    corona: 0.7,
    rays: 0.0,
    spin: 0.34,
    wobble: 0.04,
    open: 0.003,
    breath: 0.003, breathRate: 2.6,
    jitter: 0.0,
    disorder: 0.0,
    flow: 1.0,
    vein: 0.45,
    arcs: 0.0, arcJag: 0.35,
    eject: 0.0, rise: 0.38, swirl: 0.3, motes: 0.28,
    runeBeat: 2.6,
    ringSpin: 0.10,
    bloom: 1.0, aberration: 0.0, shake: 0.0,
  },
  overload: {
    energy: [1.0, 0.60, 0.24],
    power: 1.08,
    heart: 1.25,
    agitation: 0.5,
    corona: 0.9,
    rays: 0.12,
    spin: 0.78,
    wobble: 0.10,
    open: 0.075,
    breath: 0.02, breathRate: 7.0,
    jitter: 0.012,
    disorder: 0.0,
    flow: 2.2,
    vein: 0.8,
    arcs: 0.25, arcJag: 0.4,
    eject: 0.18, rise: 0.8, swirl: 0.7, motes: 0.5,
    runeBeat: 0.9,
    ringSpin: 0.26,
    bloom: 1.0, aberration: 0.1, shake: 0.0,
  },
  rampage: {
    energy: [1.0, 0.065, 0.045],
    power: 1.25,
    heart: 1.5,
    agitation: 1.0,
    corona: 1.05,
    rays: 0.3,
    spin: 1.5,
    wobble: 0.24,
    open: 0.34,
    breath: 0.06, breathRate: 13.0,
    jitter: 0.05,
    disorder: 1.0,
    flow: 4.2,
    vein: 1.1,
    arcs: 1.2, arcJag: 0.55,
    eject: 0.55, rise: 1.5, swirl: 1.6, motes: 0.7,
    runeBeat: 0.3,
    ringSpin: 0.7,
    bloom: 1.05, aberration: 0.3, shake: 0.7,
  },
};

export const NUMERIC_KEYS = Object.keys(TIERS.calm).filter(k => typeof TIERS.calm[k] === "number");
