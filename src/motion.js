/**
 * Motion presets: the animation vocabulary every svg.agent file can use.
 *
 * An element (usually a <g>) gets a class like `m-bob` and optional knobs as
 * CSS variables in its style attribute:
 *
 *   <g class="m-bob" style="--d:2.4s;--delay:-.6s;--amp:6">...</g>
 *
 *   --d      loop length (seconds)
 *   --delay  start offset; NEGATIVE values start mid-loop, which is how a row
 *            of things is staggered without a pause at the beginning
 *   --amp    how far: px for moves, degrees for turns, percent for scale/opacity
 *
 * The CSS for the presets a file uses is written into the file itself, so it
 * plays anywhere an SVG does (an <img>, a README, a CSS background) with no
 * JavaScript. Models only have to draw shapes and tag them; people can retag
 * them in the editor.
 */

const T = 'transform-box:fill-box;transform-origin:center;';
const anim = (name, timing, extra = '') => `animation:${name} var(--d,VAR_D) ${timing} var(--delay,0s) infinite${extra}`;

/** name -> {label, d (default seconds), amp (default), unit, transform (uses CSS transform), rule, frames} */
export const PRESETS = {
  bob: { label: 'Bob up and down', d: 2.4, amp: 6, unit: 'px', transform: true,
    rule: `${T}${anim('m-bob', 'ease-in-out')}`,
    frames: '0%,100%{transform:translateY(0)}50%{transform:translateY(calc(var(--amp,6)*-1px))}' },
  float: { label: 'Float around', d: 6, amp: 8, unit: 'px', transform: true,
    rule: `${T}${anim('m-float', 'ease-in-out')}`,
    frames: '0%,100%{transform:translate(0,0)}25%{transform:translate(calc(var(--amp,8)*.6px),calc(var(--amp,8)*-1px))}50%{transform:translate(calc(var(--amp,8)*1px),0)}75%{transform:translate(calc(var(--amp,8)*.4px),calc(var(--amp,8)*.8px))}' },
  'slide-x': { label: 'Slide left and right', d: 3, amp: 40, unit: 'px', transform: true,
    rule: `${T}${anim('m-slide-x', 'ease-in-out', ' alternate')}`,
    frames: 'from{transform:translateX(calc(var(--amp,40)*-.5px))}to{transform:translateX(calc(var(--amp,40)*.5px))}' },
  'slide-y': { label: 'Slide up and down', d: 3, amp: 40, unit: 'px', transform: true,
    rule: `${T}${anim('m-slide-y', 'ease-in-out', ' alternate')}`,
    frames: 'from{transform:translateY(calc(var(--amp,40)*-.5px))}to{transform:translateY(calc(var(--amp,40)*.5px))}' },
  travel: { label: 'Travel across and loop', d: 6, amp: 300, unit: 'px', transform: true,
    rule: `${T}${anim('m-travel', 'linear')}`,
    frames: 'from{transform:translateX(calc(var(--amp,300)*-.5px))}to{transform:translateX(calc(var(--amp,300)*.5px))}' },
  spin: { label: 'Spin', d: 4, amp: 360, unit: 'deg', transform: true,
    rule: `${T}${anim('m-spin', 'linear')}`,
    frames: 'to{transform:rotate(calc(var(--amp,360)*1deg))}' },
  sway: { label: 'Sway side to side', d: 3, amp: 8, unit: 'deg', transform: true,
    rule: `${T}${anim('m-sway', 'ease-in-out', ' alternate')}`,
    frames: 'from{transform:rotate(calc(var(--amp,8)*-1deg))}to{transform:rotate(calc(var(--amp,8)*1deg))}' },
  swing: { label: 'Swing from the top', d: 2.6, amp: 14, unit: 'deg', transform: true,
    rule: `transform-box:fill-box;transform-origin:50% 0%;${anim('m-swing', 'ease-in-out', ' alternate')}`,
    frames: 'from{transform:rotate(calc(var(--amp,14)*-1deg))}to{transform:rotate(calc(var(--amp,14)*1deg))}' },
  wobble: { label: 'Knock and wobble', d: 2.4, amp: 16, unit: 'deg', transform: true,
    rule: `${T}${anim('m-wobble', 'ease-in-out')}`,
    frames: '0%,55%,100%{transform:rotate(0)}30%{transform:rotate(calc(var(--amp,16)*1deg))}40%{transform:rotate(calc(var(--amp,16)*-.25deg))}47%{transform:rotate(calc(var(--amp,16)*.2deg))}' },
  shake: { label: 'Shake', d: 0.6, amp: 3, unit: 'px', transform: true,
    rule: `${T}${anim('m-shake', 'linear')}`,
    frames: '0%,100%{transform:translate(0,0)}20%{transform:translate(calc(var(--amp,3)*-1px),calc(var(--amp,3)*.5px))}40%{transform:translate(calc(var(--amp,3)*1px),calc(var(--amp,3)*-.5px))}60%{transform:translate(calc(var(--amp,3)*-.6px),calc(var(--amp,3)*-.4px))}80%{transform:translate(calc(var(--amp,3)*.6px),calc(var(--amp,3)*.4px))}' },
  pulse: { label: 'Pulse (grow and shrink)', d: 1.8, amp: 12, unit: '%', transform: true,
    rule: `${T}${anim('m-pulse', 'ease-in-out')}`,
    frames: '0%,100%{transform:scale(1)}50%{transform:scale(calc(1 + var(--amp,12)/100))}' },
  pop: { label: 'Pop in, hold, pop out', d: 3, amp: 100, unit: '%', transform: true,
    rule: `${T}${anim('m-pop', 'cubic-bezier(.3,1.5,.5,1)')}`,
    frames: '0%{transform:scale(0);opacity:0}18%,82%{transform:scale(1);opacity:1}100%{transform:scale(0);opacity:0}' },
  grow: { label: 'Grow from the bottom', d: 3, amp: 100, unit: '%', transform: true,
    rule: `transform-box:fill-box;transform-origin:50% 100%;${anim('m-grow', 'ease-in-out')}`,
    frames: '0%{transform:scaleY(0)}35%,80%{transform:scaleY(1)}100%{transform:scaleY(0)}' },
  rise: { label: 'Rise and fade (bubbles, smoke)', d: 4, amp: 60, unit: 'px', transform: true,
    rule: `${T}${anim('m-rise', 'ease-in')}`,
    frames: '0%{transform:translateY(0);opacity:0}15%{opacity:1}100%{transform:translateY(calc(var(--amp,60)*-1px));opacity:0}' },
  fall: { label: 'Fall and fade (rain, snow)', d: 3, amp: 120, unit: 'px', transform: true,
    rule: `${T}${anim('m-fall', 'linear')}`,
    frames: '0%{transform:translateY(calc(var(--amp,120)*-.5px));opacity:0}15%,85%{opacity:1}100%{transform:translateY(calc(var(--amp,120)*.5px));opacity:0}' },
  blink: { label: 'Blink', d: 1.2, amp: 100, unit: '%', transform: false,
    rule: anim('m-blink', 'steps(1,end)'),
    frames: '0%,100%{opacity:1}50%{opacity:calc(1 - var(--amp,100)/100)}' },
  fade: { label: 'Fade in and out', d: 3, amp: 100, unit: '%', transform: false,
    rule: anim('m-fade', 'ease-in-out'),
    frames: '0%,100%{opacity:calc(1 - var(--amp,100)/100)}50%{opacity:1}' },
  twinkle: { label: 'Twinkle', d: 2, amp: 70, unit: '%', transform: true,
    rule: `${T}${anim('m-twinkle', 'ease-in-out')}`,
    frames: '0%,100%{opacity:calc(1 - var(--amp,70)/100);transform:scale(.7)}50%{opacity:1;transform:scale(1)}' },
  flicker: { label: 'Flicker (neon, flame)', d: 2.2, amp: 60, unit: '%', transform: false,
    rule: anim('m-flicker', 'linear'),
    frames: '0%,18%,22%,25%,53%,57%,100%{opacity:1}20%,24%,55%{opacity:calc(1 - var(--amp,60)/100)}' },
  // The two line presets need pathLength="1" on the shape; the sanitiser adds it.
  draw: { label: 'Draw the line, hold, erase', d: 3, amp: 100, unit: '%', transform: false, line: true,
    rule: `stroke-dasharray:1;${anim('m-draw', 'ease-in-out')}`,
    frames: '0%{stroke-dashoffset:1}55%,85%{stroke-dashoffset:0}100%{stroke-dashoffset:-1}',
    still: 'stroke-dasharray:none' },
  flow: { label: 'Flow along the line (dashes)', d: 1.2, amp: 100, unit: '%', transform: false, line: true,
    rule: `stroke-dasharray:.06 .06;${anim('m-flow', 'linear')}`,
    frames: 'to{stroke-dashoffset:-.12}' },
};

export const PRESET_NAMES = Object.keys(PRESETS);
export const TRANSFORM_PRESETS = new Set(PRESET_NAMES.filter((n) => PRESETS[n].transform).map((n) => `m-${n}`));
export const LINE_PRESETS = new Set(PRESET_NAMES.filter((n) => PRESETS[n].line).map((n) => `m-${n}`));

/** The motion classes in a class attribute value. */
export const motionClasses = (cls) => String(cls || '').split(/\s+/).filter((c) => c.startsWith('m-') && PRESETS[c.slice(2)]);

/** The stylesheet for the presets a file uses (empty string when it uses none). */
export function presetCss(used) {
  const names = [...new Set(used)].map((c) => c.replace(/^m-/, '')).filter((n) => PRESETS[n]).sort();
  if (!names.length) return '';
  const rules = names.map((n) => {
    const p = PRESETS[n];
    return `.m-${n}{${p.rule.replace('VAR_D', `${p.d}s`)}}@keyframes m-${n}{${p.frames}}`;
  });
  const still = names.filter((n) => PRESETS[n].still).map((n) => `.m-${n}{${PRESETS[n].still}}`).join('');
  return `${rules.join('')}@media (prefers-reduced-motion:reduce){${names.map((n) => `.m-${n}`).join(',')}{animation:none}${still}}`;
}

/** What a model is told about the presets. */
export function presetGuide() {
  return PRESET_NAMES.map((n) => {
    const p = PRESETS[n];
    return `- m-${n}: ${p.label}. --d ${p.d}s, --amp ${p.amp}${p.unit === 'px' ? ' (px)' : p.unit === 'deg' ? ' (degrees)' : ' (percent)'}${p.line ? '. For stroked paths and lines only.' : ''}`;
  }).join('\n');
}

/** What the editor shows in its motion menu. */
export const presetList = () => PRESET_NAMES.map((n) => ({ id: `m-${n}`, label: PRESETS[n].label, d: PRESETS[n].d, amp: PRESETS[n].amp, unit: PRESETS[n].unit, line: !!PRESETS[n].line }));
