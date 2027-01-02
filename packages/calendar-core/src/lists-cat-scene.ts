const REFUSALS = ["No.", "Also no.", "Absolutely not.", "Not that."] as const;
export const LIST_CAT_GREETING = "The cat would like a word.";
export const LIST_CAT_VERDICT = "Fine. This one can stay.";

const TAIL_JOINTS = 14;
const ARM_LINKS = 7;
const ARM_LINK = 11;
const WRIST = 11.4;

/** One link of the arm: two circles and the lines that touch both, so that the arm's outline stays smooth however it bends. */
function armLink(index: number) {
  const radius = (joint: number) => WRIST + 11.6 * (1 - joint / ARM_LINKS) ** 1.4;
  const [from, to] = [radius(index), radius(index + 1)];
  const slope = (from - to) / ARM_LINK;
  const level = Math.sqrt(1 - slope * slope);
  const point = (x: number, size: number, side: number) => `${(x - size * slope).toFixed(2)} ${(side * size * level).toFixed(2)}`;
  return {
    left: -ARM_LINK - to,
    top: -from,
    width: ARM_LINK + to + from,
    height: from * 2,
    path: `M${point(0, from, -1)}L${point(-ARM_LINK, to, -1)}A${to} ${to} 0 0 0 ${point(-ARM_LINK, to, 1)}L${point(0, from, 1)}A${from} ${from} 0 1 0 ${point(0, from, -1)}Z`,
  };
}

/** The cat in its artist's own measure, its parts placed on `box`; the arm points left from its shoulder and the tail points right. */
export const LIST_CAT_DRAWING = {
  box: { left: 79, top: 100, width: 317, height: 205 },
  body: "M118.9 112.2C110.4 133.8 112.2 172 114 183.2C115.8 194.5 123.2 199 126 231.8C128.8 264.5 130 293.2 130 293.2C130 293.2 120.5 294 123 302.5C123.8 305 122.8 305 127.8 305L252.5 305C252.5 305 254.5 300 255.5 291.5C256.5 283 260 274.5 250 237.5C240 200.5 226 198 224.5 180.5C223 163 223 143.5 214 116C205 88.5 199.3 115.7 197 123.5C196.6 124.8 161.4 117.9 133.9 124.8C133 125 127.4 90.8 118.9 112.2Z",
  eyes: [
    { x: 144.6, y: 158.25 },
    { x: 190.6, y: 158.25 },
  ],
  eye: { radius: 16.5, pupil: { width: 11.8, height: 16.5 }, lid: { left: -20, top: -33, width: 40, height: 33, path: "M-20 -33H20V-9.5A20 8.6 0 0 1 -20 -9.5Z" } },
  /** From the shoulder to the paw, each part on the end of the one before; `reach` is from the wrist to the tip of the toes. */
  arm: {
    joint: ARM_LINK,
    width: 46,
    reach: 29.7,
    parts: [
      ...Array.from({ length: ARM_LINKS }, (_, index) => armLink(index)),
      {
        left: -30,
        top: -14,
        width: 42,
        height: 28,
        path: "M0 -11.4C-7.5 -11.4 -10.5 -13.2 -16.5 -13.2C-22.5 -13.2 -27 -10.4 -27.9 -7.2C-28.3 -5.7 -27.5 -4.6 -26 -4.6H-23A.5 .5 0 0 0 -23 -3.6H-27.3C-28.9 -3.6 -29.7 -1.9 -29.7 0C-29.7 1.9 -28.9 3.6 -27.3 3.6H-23A.5 .5 0 0 0 -23 4.6H-26C-27.5 4.6 -28.3 5.7 -27.9 7.2C-27 10.4 -22.5 13.2 -16.5 13.2C-10.5 13.2 -7.5 11.4 0 11.4A11.4 11.4 0 0 0 0 -11.4Z",
      },
    ],
  },
  tail: { x: 254.4, y: 294.3, width: 20, joint: 10, joints: Array.from({ length: TAIL_JOINTS }, (_, index) => `tail${index}`) },
} as const;

/** The cat's room in its own pixels: the table, the cat on it and the spot where ideas land. */
export type ListCatRoom = {
  width: number;
  height: number;
  table: { left: number; top: number; width: number; height: number };
  legs: readonly number[];
  cat: { left: number; width: number };
  tile: { left: number; width: number };
  drop: number;
  /** How far the paw pushes an idea before it flicks it off. */
  push: number;
  /** Where a pushed idea comes to rest on the floor, and how far it is turned. */
  landings: readonly (readonly [x: number, rotate: number])[];
  /** How small it looks there, so that one with a tall picture still fits under the table. */
  landed: number;
};

const WIDE_ROOM: ListCatRoom = {
  width: 940,
  height: 560,
  table: { left: 324, top: 372, width: 616, height: 16 },
  legs: [414, 854],
  cat: { left: 400, width: 470 },
  tile: { left: 252, width: 156 },
  drop: 220,
  push: 24,
  landings: [[-120, -9], [50, 12], [-30, -4], [-205, 7]],
  landed: 0.8,
};

const NARROW_ROOM: ListCatRoom = {
  width: 358,
  height: 424,
  table: { left: 56, top: 268, width: 318, height: 12 },
  legs: [116],
  cat: { left: 106, width: 268 },
  tile: { left: 5, width: 110 },
  drop: 150,
  push: 14,
  landings: [[-4, -9], [84, 12], [30, -4], [140, 7]],
  landed: 0.62,
};

/** The room that suits a space, and how much to scale it to fit. */
export function listCatRoom(width: number, height: number): { room: ListCatRoom; scale: number } {
  const room = width < 700 ? NARROW_ROOM : WIDE_ROOM;
  return { room, scale: Math.min(1.2, width / room.width, height / room.height) };
}

const AT_REST = { x: 0, y: 0, rotate: 0, scale: 1, opacity: 1, upper: 0 };
type Pose = typeof AT_REST;
type Ease = (progress: number) => number;
type Key = Partial<Pose> & { at: number; ease?: Ease | Partial<Record<keyof Pose, Ease>> };

/** One part's movement as points in time with straight lines between them, so CSS and Reanimated play it alike; what it leaves out stays as drawn. */
export type ListCatTrack = { at: number[] } & Partial<Record<Exclude<keyof Pose, "upper">, number[]>>;

export type ListCatScene = {
  duration: number;
  /** By part: the `shoulder`, every joint of the `arm` after it, both eyes' `lid` and `pupil`, and the tail's joints. */
  cat: Record<string, ListCatTrack>;
  tiles: ListCatTrack[];
  /** What the cat says from when; the last is its verdict. */
  captions: { at: number; text: string }[];
};

const EASE_POINTS = 12;
const linear: Ease = (progress) => progress;
const easeIn: Ease = (progress) => progress * progress;
const easeOut: Ease = (progress) => 1 - (1 - progress) ** 2;
const easeInOut: Ease = (progress) => progress * progress * (3 - 2 * progress);
/** As soft at both ends as `easeInOut`, but ahead of it or behind it. */
const early: Ease = (progress) => 1 - (1 - easeInOut(progress)) ** 1.7;
const late: Ease = (progress) => easeInOut(progress) ** 1.7;
/** The second half of a fall that began with `easeIn`. */
const fallOn: Ease = (progress) => ((1 + progress) ** 2 - 1) / 3;
const overshoot: Ease = (progress) => 1 + 2.55 * (progress - 1) ** 3 + 1.55 * (progress - 1) ** 2;

/** Works out the points between `keys`, for only the `channels` that move. */
function track<Channel extends keyof Pose>(channels: readonly Channel[], keys: readonly Key[]): { at: number[] } & Record<Channel, number[]> {
  const at: number[] = [];
  const points = {} as Record<Channel, number[]>;
  for (const channel of channels) points[channel] = [];
  let from = 0;
  let pose: Pose = { ...AT_REST, ...keys[0] };
  for (const { at: until, ease = linear, ...change } of keys) {
    const next = { ...pose, ...change };
    const count = ease === linear ? 1 : EASE_POINTS;
    for (let point = 1; point <= count; point++) {
      at.push(from + ((until - from) * point) / count);
      for (const channel of channels) {
        const eased = (typeof ease === "function" ? ease : (ease[channel] ?? linear))(point / count);
        points[channel].push(pose[channel] + (next[channel] - pose[channel]) * eased);
      }
    }
    from = until;
    pose = next;
  }
  return { at, ...points };
}

/** Where the shoulder is when the toes are at `x`, `y` and the arm runs from `upper` at the shoulder to `rotate` at the paw, in degrees towards the floor; the body hides how it slides. */
function shoulderOf(x: number, y: number, rotate: number, upper: number) {
  const { joint, reach, parts } = LIST_CAT_DRAWING.arm;
  const bend = (upper - rotate) / (parts.length - 1);
  const shoulder = { x, y, bend };
  parts.forEach((_, index) => {
    const turn = ((rotate + index * bend) * Math.PI) / 180;
    shoulder.x += (index ? joint : reach) * Math.cos(turn);
    shoulder.y -= (index ? joint : reach) * Math.sin(turn);
  });
  return shoulder;
}

/** The tail's bend at each joint: `low` along the table with its tip up, `high` in an S. */
const TAIL_BENDS = LIST_CAT_DRAWING.tail.joints.map((_, index) => {
  const along = index / (TAIL_JOINTS - 1);
  return {
    low: along < 0.6 ? 0 : -11 * Math.sin((Math.PI / 2) * ((along - 0.6) / 0.4)),
    high: along < 0.62 ? -10.5 * Math.sin(Math.PI * (along / 0.62)) - 1.2 : 9 * Math.sin((Math.PI / 2) * ((along - 0.62) / 0.38)),
  };
});
/** How much later each joint moves than the one before, which makes the tail swing like a whip. */
const TAIL_LAG_MS = 22;

const START_MS = 380;
const LAND_MS = 380;
const LIFT_MS = 620;
const FALL_MS = 560;
const HESITATE_MS = 620;
const GROW_MS = 420;
const SWAY_MS = 950;
/** The tail swings this often beside the pick, then rests. */
const SWAYS = 12;

/** The arm as the leg the cat sits on, hidden by the body. */
const STANDING = { x: 143, y: 302, rotate: 86, upper: 86 };
/** The leg swings out before it rises, and the paw hangs until the arm is nearly there. */
const LIFT: Key["ease"] = { x: early, y: easeInOut, upper: early, rotate: late };
/** The paw comes back in before the leg goes down. */
const LOWER: Key["ease"] = { x: easeInOut, y: late, upper: late, rotate: easeInOut };

function dropKeys(room: ListCatRoom, at: number): Key[] {
  return [
    { at, y: -room.drop, opacity: 0 },
    { at: at + LAND_MS, y: 0, opacity: 1, ease: { y: easeIn, opacity: (progress) => Math.min(1, progress * 2) } },
    { at: at + LAND_MS + 80, y: -8, ease: easeOut },
    { at: at + LAND_MS + 160, y: 0, ease: easeIn },
  ];
}

/** Everything that happens from waking the cat to its verdict, and its tail after that, worked out in advance for `count` dealt ideas. */
export function listCatScene(room: ListCatRoom, count: number, random: () => number = Math.random): ListCatScene {
  const firstRefusal = Math.floor(random() * REFUSALS.length);
  const { box, tail } = LIST_CAT_DRAWING;
  const unit = room.cat.width / box.width;
  // Where the toes are against an idea that has been pushed this far.
  const edgeAt = (pushed: number) => box.left + (room.tile.left + room.tile.width - pushed - room.cat.left) / unit;
  const arm: Key[] = [{ at: 0, ...STANDING }];
  const lift: Key[] = [{ at: 0, x: 1 }];
  const lids: Key[] = [{ at: 0 }];
  const pupils: Key[] = [{ at: 0 }];
  const tiles: ListCatTrack[] = [];
  const captions: ListCatScene["captions"] = [];
  const floor = room.height - room.table.top - 4;
  const look = { x: -4.5 * unit, y: 3 * unit };
  const blink = (at: number, slowly = 1) => {
    lids.push({ at }, { at: at + 110 * slowly, y: 15 * unit, ease: easeInOut }, { at: at + 150 * slowly }, { at: at + 320 * slowly, y: 0, ease: easeInOut });
  };
  let now = START_MS;
  for (let index = 0; index < count; index++) {
    const drop = dropKeys(room, now);
    pupils.push({ at: now }, { at: now + 140, x: look.x, y: -3 * unit, ease: easeInOut }, { at: now + LAND_MS, ...look, ease: easeIn });
    const landed = now + LAND_MS;
    const touch = landed + LIFT_MS;
    lift.push({ at: now }, { at: touch, x: 0.1, ease: easeInOut });
    arm.push({ at: landed }, { at: touch, x: edgeAt(0), y: 258, rotate: -2, upper: 26, ease: LIFT });
    if (index === count - 1) {
      captions.push({ at: landed + LIFT_MS / 2, text: "Hmm." });
      const back = touch + HESITATE_MS;
      now = back + 440;
      pupils.push({ at: touch + 180 }, { at: touch + 360, x: 0, y: 0, ease: easeInOut });
      arm.push({ at: back }, { at: now, ...STANDING, ease: LOWER });
      lift.push({ at: back }, { at: now, x: 1, ease: easeInOut });
      blink(back, 1.6);
      captions.push({ at: now, text: LIST_CAT_VERDICT });
      tiles.push(track(["x", "y", "rotate", "scale", "opacity"], [...drop, { at: now }, { at: now + GROW_MS, scale: 1.16, ease: overshoot }]));
      continue;
    }
    const pushed = touch + 560;
    const flick = pushed + 150;
    const fallen = flick + FALL_MS;
    const [x, rotate] = room.landings[index % room.landings.length] ?? [0, 0];
    captions.push({ at: touch, text: REFUSALS[(firstRefusal + index) % REFUSALS.length] ?? "No." });
    // It stares at you while it pushes.
    pupils.push({ at: touch }, { at: touch + 160, x: 0, y: 0, ease: easeInOut });
    lids.push({ at: touch }, { at: touch + 240, y: 2.5 * unit, ease: easeInOut }, { at: flick + 120 });
    blink(flick + 260);
    arm.push(
      { at: touch + 60 },
      { at: pushed, x: edgeAt(room.push), ease: easeInOut },
      { at: flick },
      { at: flick + 130, x: edgeAt(room.push) - 20, y: 250, rotate: -14, upper: 25, ease: easeOut },
      { at: flick + 230, y: 257, rotate: 4, upper: 25, ease: easeInOut },
      { at: flick + 680, ...STANDING, ease: LOWER },
    );
    lift.push({ at: flick }, { at: flick + 380, x: 1, ease: easeInOut });
    tiles.push(
      track(["x", "y", "rotate", "scale", "opacity"], [
        ...drop,
        { at: touch + 60 },
        { at: pushed, x: -room.push, rotate: -2, ease: easeInOut },
        { at: flick },
        // Off to the left first, so that one that lands under the table does not fall through it.
        { at: flick + FALL_MS / 2, x: Math.min(x * 0.6, -room.push - room.tile.width / 5), y: floor / 4, rotate: -24, ease: { x: easeOut, y: easeIn, rotate: easeOut } },
        { at: fallen, x, y: floor, rotate: rotate - 14, scale: room.landed, ease: { x: easeInOut, y: fallOn, rotate: easeInOut } },
        { at: fallen + 90, rotate: rotate + 3, ease: easeOut },
        { at: fallen + 190, rotate, ease: easeInOut },
        { at: fallen + 440, opacity: 0.5 },
      ]),
    );
    now = flick + 380;
  }
  for (let sway = 0; sway < SWAYS; sway++) {
    lift.push({ at: now + (sway + 1) * SWAY_MS, x: sway % 2 ? 1 : 0.35, ease: easeInOut });
    if (sway % 4 === 1) blink(now + sway * SWAY_MS, 1.6);
  }
  const swings = track(["x"], lift);
  const { at: moments, ...paw } = track(["x", "y", "rotate", "upper"], arm);
  const shoulders = moments.map((_, point) => shoulderOf(paw.x[point] ?? 0, paw.y[point] ?? 0, paw.rotate[point] ?? 0, paw.upper[point] ?? 0));
  const joints = TAIL_BENDS.map(({ low, high }, index): [string, ListCatTrack] => [
    `tail${index}`,
    { at: swings.at.map((at) => at + index * TAIL_LAG_MS), rotate: swings.x.map((share) => low + (high - low) * share) },
  ]);
  return {
    duration: now + SWAYS * SWAY_MS + tail.joints.length * TAIL_LAG_MS,
    cat: {
      shoulder: {
        at: moments,
        x: shoulders.map(({ x }) => (x - box.left) * unit),
        y: shoulders.map(({ y }) => (y - box.top) * unit),
        rotate: paw.upper.map((upper) => -upper),
      },
      arm: { at: moments, rotate: shoulders.map(({ bend }) => bend) },
      lid: track(["y"], lids),
      pupil: track(["x", "y"], pupils),
      ...Object.fromEntries(joints),
    },
    tiles,
    captions,
  };
}
