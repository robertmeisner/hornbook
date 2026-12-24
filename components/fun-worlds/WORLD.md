# How to write a world

Fun mode shows the work of a project as a small 3D world. A **world** is one folder with one file that draws. This page tells everything you need to write one, and it
expects no knowledge of Hornbook. You need some JavaScript and a little [three.js](https://threejs.org), the 3D library that lies beside the stage in `three/`.

Three parts work together:

- The **page** knows the facts and says them in words. It also decides which world is shown.
- The **stage** (`stage/stage.js`) owns the picture, the clock, the eye, the labels and the pointer. It draws one world at a time.
- The **world** gets the facts and puts things into the picture. Nothing else is its business.

All worlds are told the same facts in the same form. [STATE.md](STATE.md) lists them: read its first page before you go on.

## Your first world

1. Copy the folder [worlds/start-here/](worlds/start-here/index.js) and give it another name, for example `worlds/harbour/`. It is a complete world in about a hundred lines.
2. In a copy of Hornbook's source, run `node test/fun-stage-page.mjs`. It prints an address. Open it in your browser: every folder in `worlds/` can be chosen there.
3. Change something in your `index.js` and load the page again.

The page shows the invented bakery of [sample.js](sample.js): a quiet, a usual and a busy moment, a failed one, a project that has just begun, and one day that plays by itself.
You need no project, no account and no connection to the internet.

A world lives in `worlds/<name>/` and brings all its files itself. It may import three things: `three`, its own files, and `../../stage/kit/ease.js`, which holds small
number helpers and nothing else. A world may later run in a closed frame. So it opens no connection, names no address on the internet, and keeps nothing in the browser's storage.

## What a world is

`index.js` has one default export:

```js
import * as THREE from 'three';

export default {
  lens: { fov: [38, 52], near: 0.5, far: 900 },
  picture: { managed: true, shadows: false, exposure: 1, tone: THREE.NoToneMapping },
  legend: [{ sign: '■', means: 'A cube is an open task.' }],
  create({ THREE, renderer, scene, camera, kit, look, still, tall, finished }) { return new Harbour(); },
};
```

| Part | Must it be there? | What it is |
| --- | --- | --- |
| `create` | yes | Makes the world and answers with an object: see "What the stage calls" |
| `legend` | no | Explains your signs to people: `sign` is one character, `means` one plain sentence |
| `lens` | no | `fov`: the angle of the picture in degrees, first on a wide and then on a tall window. `near` and `far`: what is closer or farther is not drawn |
| `picture` | no | How colours come to the screen. `managed: false`: no conversion of colours. `shadows`: the lights throw shadows. `exposure` and `tone` are those of three.js |

Left out, `lens` and `picture` are as shown above. `create` is handed:

| Name | What it is |
| --- | --- |
| `THREE` | The library, the same as from `import` |
| `renderer`, `scene`, `camera` | Of three.js. Put your things into `scene`. The stage moves the camera |
| `kit` | Helpers for colour, light, journeys and many things at once: see "The kit" |
| `look` | `dark` or `light` |
| `still` | `true` when the person asked their computer for less motion |
| `tall` | `true` on a window that is much taller than wide, such as a phone. When that changes, the stage makes your world anew |
| `finished` | All finished work: see "Finished work" |

## What the stage calls

`create` answers with an object. These are its calls. Four must be there. Without one of them the stage does not show the world.

| Call | Must it be there? | What it does |
| --- | --- | --- |
| `show(state, { work, flows, moments, past, fast, instant })` | yes | New facts, see [STATE.md](STATE.md). Note where things should go now and move them there in `frame`. When `instant` is `true`, everything stands there at once |
| `frame(dt, t)` | yes | Get one picture ready. `dt`: seconds since the last one, never more than 0.05. `t`: the same as `kit.t`. The stage draws the scene right after it |
| `things()` | yes | A list of what can be pointed at now, see "Things and labels" |
| `view(id)` | yes | Where to look from, see "The eye" |
| `finishedAt()` | no | Where each finished task stands, see "Finished work" |
| `finished(ids)` | no | Light up these finished tasks. `null`: none. Without it a search shows only rings and labels |
| `setLook(look)` | no | Change to the `dark` or `light` look in place. `kit.ink` has changed already. Without it the stage makes your world anew |
| `touched(id)` | no | Somebody chose this thing, or nothing (`null`). A good place for a small surprise |
| `draw(renderer)` | no | Draw the picture yourself, for mirrors or several passes. End on the canvas. Without it the stage draws `scene` |
| `size({ w, h, ratio, tall })` | no | The window or its number of pixels changed. Only needed for pictures you draw into yourself |
| `guard(pose)` | no | A last word on the eye: change the pose in place so that it is never under the ground or inside a wall |
| `hides(place)` | no | `true` when this place cannot be seen now, for example behind a planet. It then gets no label and cannot be pointed at |
| `limits` | no | How far a hand may move the eye: `{ el: [low, high], dist: [near, far], box: [[x, y, z], [x, y, z]] }` |
| `breathe` | no | How much the eye sways by itself, in radians. Left out it is 0.07. 0: not at all |
| `quiet` | no | `true` while a big show plays: only the labels that must be seen stay |
| `dispose()` | no | Clean up what is neither in the scene nor given to `kit.own` |

`show` always comes before the first `frame`, `things`, `view`, `finished`, `finishedAt` or `touched`. `limits`, `breathe` and `quiet` are values and not calls.

**When a world breaks.** An error in any of these calls takes your world off the stage. The page is told once, with the name of the world and the reason, and the world that was
shown before comes back. If there was none, or it breaks as well, the picture stays empty. The full error stands in the console of the browser. A mistake in a
shader is no error in this sense: the thing is simply missing, and only the console tells why.

**Cleaning up is done for you.** When a world goes, the stage frees everything in the scene and everything given to `kit.own`. Use no `setTimeout`, no
`requestAnimationFrame` and no listeners on the page. Clocks are in the kit, and the stage tells you what is pointed at.

## The kit

`kit` is made anew for each world. What it draws is in the scene at once and goes with the world. In this section `crowd`, `pool`, `cast`, `path`, `streams` and `lamps` stand for what
the call of the same name answers.

### Clocks and conditions

| Name | What it is |
| --- | --- |
| `kit.t` | Seconds, for calm motion that goes on by itself. Stands still in reduced motion |
| `kit.now` | Seconds that always run, for a show that was started |
| `kit.dt` | Seconds since the last picture |
| `kit.work` | How much goes on, 0 to 1.5, changing softly. Use it for the light and the speed of everything that is not a single fact |
| `kit.pace` | 1, and more while a day is played quickly: journeys and shows must be that much quicker |
| `kit.quality` | 1, or less when the computer cannot keep up. Leave out small things below 0.8 |
| `kit.look`, `kit.dark` | The look now: its name, and `true` for the dark one |
| `kit.still`, `kit.tall`, `kit.finished` | As handed to `create` |
| `kit.marked(id)` | `true` when this thing is pointed at or chosen: make it a little bigger or brighter |

### Numbers

These are also in `../../stage/kit/ease.js`, under the same names.

| Name | What it does |
| --- | --- |
| `kit.near(a, b, rate, dt)` | Moves `a` a bit towards `b`, the same on a slow and a fast screen. `rate` 1 is slow, 4 brisk, 10 nearly at once |
| `kit.clamp(x, a, b)` | `x`, but never below `a` or above `b`. Left out these are 0 and 1 |
| `kit.mix(a, b, k)` | From `a` (`k` is 0) to `b` (`k` is 1) |
| `kit.smooth(x, a, b)` | 0 below `a`, 1 above `b`, soft in between |
| `kit.glide(x)` | 0 to 1, slow at both ends |
| `kit.spring(x)` | 0 to 1, a little too far and back: for things that pop up |
| `kit.random()` | A chance number from 0 to 1. The row of them is the same in every visit |
| `kit.dice(seed)` | Answers with a function like `kit.random` that has a row of its own |
| `kit.hash(text)` | A number from 0 to 1 that is always the same for the same text |
| `kit.daylight(time)` | The hour of a moment where the reader is: `{ hour, day, dusk }`. `day` and `dusk` go from 0 to 1 |
| `kit.TAU` | A whole turn in radians |

### Colours

The same meaning has the same colour in every world. The colours of `kit.ink` change by themselves with the look, so use them each time and never keep a copy.
What waits for the person is always `kit.ink.amber` and a failure always `kit.ink.red`. Nothing else is ever red.

| Name | What it is |
| --- | --- |
| `kit.ink.magenta`, `kit.ink.violet`, `kit.ink.cyan`, `kit.ink.pale`, `kit.ink.mint`, `kit.ink.amber`, `kit.ink.red`, `kit.ink.gold` | The colours |
| `kit.ink.ground`, `kit.ink.text` | The colour behind everything, and that of writing |
| `kit.ink.station(key)` | The colour of a station |
| `kit.ink.kind(kind)` | The colour of what an agent does |
| `kit.ink.priority(priority)` | The colour of how urgent a task is |
| `kit.ink.agent(agent)` | The colour of an agent: that of its kind, or red when it stopped |
| `kit.ink.look`, `kit.ink.light` | The look now: its name, and `true` for the light one |
| `kit.ink.seen` | The same colours by name, as plain screen numbers for your own shaders |
| `kit.seen(colour)` | Turns any colour into such numbers. The next call uses the same object again, so copy what you want to keep |

### Many things at once

Hundreds of single objects are slow. A crowd draws many equal ones in one go. You fill it anew in every picture.

```js
this.trees = kit.crowd(new THREE.ConeGeometry(1, 2, 8), new THREE.MeshStandardMaterial(), 500, { colour: true });
// in frame():
this.trees.begin(); for (const place of places) this.trees.add(place, 1, [0, 0.3, 0], kit.ink.mint); this.trees.end();
```

| Name | What it does |
| --- | --- |
| `kit.crowd(shape, material, most, options)` | Up to `most` equal things. Options: `colour: true` gives each one its own colour, `data: { aMood: 4 }` its own numbers for your shader, `cast` and `receive` shadows, `order` when it is drawn |
| `crowd.begin()`, `crowd.end()` | Before the first and after the last thing of a picture |
| `crowd.add(place, size, turn, colour)` | One thing. `size` is a number or `[x, y, z]`, `turn` is `[x, y, z]` in radians. Answers its number, or -1 when the crowd is full |
| `crowd.put(matrix, colour)` | The same with a matrix of three.js |
| `crowd.set(name, i, a, b, c, d)` | The own numbers of thing `i` |
| `crowd.mesh` | The object of three.js in the scene |
| `kit.pool(shape, layout, most, material, options)` | Like a crowd, for your own shader: `layout` is `{ aPos: 4 }`, a name and how many numbers it has |
| `pool.begin()`, `pool.end()` | As for a crowd |
| `pool.next()` | The number of the next thing, or -1 when the pool is full |
| `pool.set(name, i, a, b, c, d)` | The numbers of thing `i` |
| `pool.mesh`, `pool.geometry` | The objects of three.js |
| `kit.melt(parts)` | One shape out of many, for a house or a whole town that stands still. A part is `{ shape, colour, at, turn, size }`. It may have `matrix` in place of the last three, `own: { aGlow: 1 }` for your shader, and `keep: true` when you use its shape again. Draw the result with `vertexColors: true` |

### Things that come, go on and leave

Tasks and agents come, travel from station to station and leave. A cast keeps track of that. You say where a thing belongs, and the cast says where it is in this picture.

```js
this.tasks = kit.cast({
  place: (task, out, actor) => { const s = SPOTS[task.station]; out.x = s.x + actor.seed; out.y = 0; out.z = s.z; },
  way: (actor, from, to) => this.paths[`${from}>${to}`] ?? null,
});
// in show():  this.tasks.sync(state.tasks, instant);
// in frame(): this.tasks.frame(dt, kit.pace); for (const a of this.tasks) this.cubes.add(a.at, a.show);
```

| Name | What it does |
| --- | --- |
| `kit.cast(options)` | Options: `place(data, out, actor)` writes where a thing belongs into `out`; it is asked in every picture. `stop(data)` is the word for where it stands: another word means a journey. Left out it is the station. `way(actor, from, to)` answers the path of a journey, or `null` for a small bow as high as `arc`. `exit(actor)` answers the path of a last journey, or `null`: then the thing fades away. `seconds` is how long a journey takes, 1.8 if left out. `still` is set for you |
| `cast.sync(list, instant)` | The things that are there now, each with an `id` |
| `cast.frame(dt, pace)` | Moves them all by one picture |
| `cast.get(id)`, `cast.size` | One of them, and how many there are |
| `cast.moving(actor)` | 0 when it rests, up to 1 in the middle of a journey |
| `kit.path(points, options)` | A way through points `[x, y, z]`, measured so that equal steps are equally long. `round: false` makes straight pieces. `per`: into how many pieces each stretch is cut, 14 if left out |
| `path.at(k, out)` | Writes the place at `k` of the way into `out`: 0 is the beginning, 1 the end |
| `path.ahead(k, out)` | Writes the direction of travel there |
| `path.length` | How long the way is |

You can go through a cast with `for … of`. Each one of it is an **actor**: `id`, `data` (the task or agent), `at` (where it is now), `show` (0 to 1: how much of it is there),
`seed` (0 to 1, always the same for this thing), `stop`, `trip` (its journey, or `null`) and `leaving`. In reduced motion nobody travels: things fade out and in.

### Light

Light is drawn without heavy effects. In the dark look it shines, and in the light look it lies on the page like colour. Say it again in every `frame`.

| Name | What it does |
| --- | --- |
| `kit.lights.glow(place, size, colour, strength, kind, phase, turn)` | A light as big as `size`. `kind`: `soft`, `spot` (a disc), `call` (rings that keep going out: something waits or failed), `ring` or `burst`. Those two open as `phase` goes from 0 to 1; `turn` turns the burst |
| `kit.lights.beam(from, to, wideFrom, wideTo, colour, strength, kind, speed)` | A line of light. `kind`: `flow` (moves with `speed`), `line`, or `pillar` (the light that stands over a failure) |
| `kit.lights.stamp(place, size, colour, kind, seconds)` | A `ring` or a `burst` that plays once by itself. Say it once: it is the mark of a moment |
| `kit.sparks.burst(place, colour, count, far, options)` | Small lights in all directions. Options: `seconds`, `size`, `up` |
| `kit.sparks.fly(from, to, colour, options)` | One small light that flies. Options: `seconds`, `size`, `arc` (how high it rises), `wait` (seconds before it starts), `bubble: true` (a ring). None flies in reduced motion |

One picture has room for 420 glows and 220 beams. What is too much is left out, so say the important ones first. At most 1,200 sparks fly at once.

### Writing on things

| Name | What it does |
| --- | --- |
| `kit.letters.set(key, text, matrix, options)` | A number or a short word in the world. `key` is your name for the sign, `matrix` says where its middle lies; it looks along its own +z. Options: `size`, `colour`, `width` (the longest it may be), `alpha` |
| `kit.letters.drop(key)` | Takes the sign away |

There is room for 600 letters. The stage already writes labels, so do not write the same words into the world.

### Your own shaders

| Name | What it does |
| --- | --- |
| `kit.light(shader, uniforms, options)` | A see-through material of light. `shader` is `{ v, f }`, the two programs. End `f` with `gl_FragColor = lay(colour, strength);` |
| `kit.solid(shader, uniforms, options)` | The same for something solid. `options` are those of a material of three.js |
| `kit.screen(f, uniforms)` | A picture behind everything. `f` is one program and gets `vAt`, from -1 to 1 over the screen |
| `kit.uniforms` | The numbers that all these programs know already |

Every such program knows `uTime` (`kit.t`), `uNow`, `uWork`, `uDay` (0 in the dark look, 1 in the light one), `uPx` and the colours `uMag`, `uVio`, `uCya`, `uPale`, `uMint`, `uAmber`,
`uRed`, `uGold` and `uBg`. It can call `lay(colour, strength)`, `h11`, `h21`, `n2` and `fbm` for chance and clouds, and `spectrum(v)` from cyan through violet to magenta.
Write the colour that is to be seen on the screen. For the materials of three.js, use `kit.ink`.

### Cleaning up

| Name | What it does |
| --- | --- |
| `kit.own(thing)` | Hands over something that is not in the scene, such as a picture you draw into. It is freed with the world. Answers the same thing |
| `kit.drop(thing)` | Frees something before that, for example a shape you build anew |

## The ways

The path from an idea to a version should be seen even when nothing moves. Make a path for each usual way of [STATE.md](STATE.md) and give them to the kit. Let ways back run apart from ways forward.

| Name | What it does |
| --- | --- |
| `kit.streams(paths, options)` | Draws the ways as lines of light. `paths` is `{ 'ready>build': kit.path([…]) }`, at most 20. Options: `width`, `base` (how visible a way is that nobody took), `colour(way)`, `order` |
| `streams.set(flows, instant)` | Call it in `show`. A way then carries as many lights as tasks took it in the last hour, at most 40, and none where nobody went |
| `streams.frame(dt)` | Call it in `frame` |
| `streams.things()` | The ways, ready for your `things()` |
| `kit.travellers(count, t, speed, each)` | For boats or carts in place of lights: calls `each(k, i)` for each of `count`, with the share `k` of the way where it is now. `speed` is shares of the way in a second |

Keep the number honest: as many boats as tasks went there, and none where none did.

## Finished work

Every finished task has a place of its own in the world, in the order of `finished.list`. `state.done.listed` of them are finished at the moment that is shown. An earlier moment shows
fewer. The project may have more than are listed (`state.done.count`): draw those too, without a name. Leave room for some hundred more.

`finishedAt()` makes each one findable: people can point at it, and the eye can fly to it, to a day or to a search. It answers `null` or

```js
{ places, count: state.done.listed, size: 0.2 }
```

`places` is a `Float32Array` with x, y and z of each task in the order of the list, `count` how many of them are there, `size` how big one is.

| Name | What it does |
| --- | --- |
| `kit.lamps(options)` | One number for each finished task, 1 when it is lit, for a shader of yours. Options: `spare` (room for more, 300 if left out), `instanced: false` for points in place of a crowd |
| `lamps.set(ids)` | Call it in `finished(ids)` |
| `lamps.frame(dt)` | Call it in `frame` |
| `lamps.attribute` | The numbers: put them on your shape with `setAttribute` |
| `lamps.uniforms` | `uLit`, 0 to 1: how far the search is switched on. Lit tasks shine and the others step back |
| `lamps.on` | `true` while something is lit |

If a day has a thing of its own, such as a page or a branch, name it `day:2026-03-02` in `things()`.

## Things and labels

You make no labels and listen to no pointer. `things()` answers with what is there, in every picture:

```js
{ id: 'agent:a1', at: place, size: 0.8 }
{ id: 'landing', at: place, size: 5, anchor: front, side: 'below' }
{ id: 'extra:owl', at: place, size: 1, label: false, words: { head: 'An owl', text: 'Awake since six' } }
```

| Part of a thing | What it is |
| --- | --- |
| `id` | Its name, from the list "Names of things" in [STATE.md](STATE.md) |
| `at` | Where it is: `{ x, y, z }`. Give a dancing agent an `at` that does not dance, so that its label is calm |
| `along` | In place of `at`, for a long thing: a list of places |
| `size` | How big it is: its radius in the world |
| `anchor` | Where its label belongs, if that is not `at` |
| `side` | Where the label would like to stand: `left`, `right`, `above` or `below` |
| `label` | `false`: a label only when it is pointed at. `true`: whenever there is room. Leave it out, and the stage decides |
| `rank` | How important the label is. Leave it out: the stage puts what matters first. Agents have 460, the landing 800 |
| `hidden` | `true` while it is not there |
| `words` | `{ head, text }`, only for a surprise of your own |

Name all of these, so that people find in every world the same things:

- each `station:…`, all ten, every task of `state.tasks` and every agent of `state.agents`
- `landing` while there is one, and `needs` when `state.project.needsYou` is more than 0
- the ways, and `project:…` for each of `state.others`, small and far away

The stage does the rest. It writes the words, chooses who gets a label when there is not room for all, and keeps labels off each other and off the parts of the page.

## Showing the facts

- **Quiet, usual and busy look different at first sight**, by the number of things, by motion and by light. Every difference is a fact. When `work` is 0, the world rests and nothing pretends to work.
- **An agent shows without words that it works** (`life`), at what (`kind`) and how far it is (`step` of `steps`, empty for the past). One that stopped is red and still.
- **Show a stopped agent at the agent, never at its task.** In the past its task may have moved on.
- **A failure is seen first**: red, with a `pillar` over it and a `call`. What waits for the person gets a `call` in amber.
- **Each moment gets one small show**, at the place where it happened. `state` is the new one already, and tasks travel by themselves with a cast. While a day plays quickly
  (`fast`) many moments come in a second. `stamp` and `sparks` can take that. A big show leaves one out while the last still plays.
- **It grows with the work.** Try no agent and twenty, one task and a hundred and thirty.
- **Both looks are made**, not only the dark one. The light one is a page of pale lilac, not white fog.
- **In reduced motion nothing travels, sways or pulses**, and every fact is still there. The kit does this for you. Your own motion does it too if it follows `kit.t`.

## The eye

`view(id)` says where to look from. `null` asks for the first sight. It must hold the whole way from idea to version.

```js
view(id) {
  if (id === null) return { az: 0.4, el: 0.3, holds: [[-20, 0, 0, 3], [20, 0, 0, 3]], room: 1.05 };
  return null;
}
```

| Part of a pose | What it is |
| --- | --- |
| `at` | The place it looks at, `[x, y, z]` |
| `az` | From which side, in radians: 0 is from +z, more goes towards +x |
| `el` | How far from above, in radians: 0 is level with the ground |
| `dist` | From how far away |
| `roll` | How far the picture is tilted, in radians |
| `holds` | In place of `at` and `dist`: places `[x, y, z, radius]` that must be in the picture. The stage finds the rest, on a phone and beside an open panel too |
| `room` | Air around them: 1.04 if left out |

Other names that come are those of every thing and every finished task, `day:…` and `done`. Answer `null` and the stage flies there by itself. The call comes in
every picture of a flight, so keep it quick. While nobody touches the picture, the eye visits failures, the landing, some agents and the finished work, and comes home.

## Limits

- The stage draws 30 to 60 pictures a second on every screen, and none while the page is hidden. In reduced motion it draws fewer while nothing happens.
- When pictures come too late, the stage draws them coarser (`kit.quality`). That is a rescue and not a plan. Try your world on a plain computer.
- Draw equal things as a crowd and melt what stands still. About a hundred draw calls for one picture are plenty. `stage.info()` tells how many there are.
- Make no new objects in `frame`: keep places and matrices and use them again. Large see-through surfaces cost the most.
- A world should be made in less than a second.

## Is it finished?

1. The quiet, usual and busy moments look different at first sight.
2. One sees the way from idea to version, where much goes, where it piles up and what goes back.
3. In the failed moment the failure, the stopped agent and what waits for the person are seen within a second.
4. A project that has just begun looks like a promise and not like a hole.
5. The day plays without jumps, and finished work grows.
6. Everything named above can be pointed at, with a mouse and with a finger.
7. It works on a wide window and on a phone, dark and light, and in reduced motion.
8. After ten changes to another world and back, `geometries`, `textures` and `programs` of `stage.info()` are as before.
9. The legend explains every sign.

## For the page: how the stage is used

The stage and the worlds import the library by its name, `three`. So the page needs an import map before its first script:

```html
<script type="importmap">{ "imports": { "three": "./three/build/three.module.js" } }</script>
```

```js
import { makeStage, hasWebGL } from './stage/stage.js';
import { finishedWork } from './stage/finished.js';

const worlds = [{ id: 'start-here', name: 'Start here', about: 'One sentence.', load: () => import('./worlds/start-here/index.js') }];
const stage = makeStage({ canvas, labels, worlds, finished: finishedWork(tasks), on: { failed: ({ name, reason }) => tell(name, reason) } });
await stage.world('start-here');
stage.show(state, { flows, moments: [] });
```

`hasWebGL()` answers whether this browser can draw 3D at all. Ask it first. Options of `makeStage`:

| Option | What it is |
| --- | --- |
| `canvas` | The `<canvas>`. The stage listens to its pointer, its wheel and its size |
| `labels` | An empty element that lies exactly over the canvas. The stage fills it. Let the pointer pass through it (`pointer-events: none`) |
| `worlds` | The worlds there are: `{ id, name, about, load }`, where `load` answers with the promise of an `import` |
| `look` | `dark` (if left out) or `light` |
| `still` | `true` for reduced motion |
| `calm` | `true`: the eye does not go for a flight by itself, good for pictures |
| `walls` | Which parts of the page lie over the picture: a selector, `[data-wall]` if left out, or a function that answers with the elements. Labels keep off them |
| `finished` | The finished work, made with `finishedWork(tasks)`: see [STATE.md](STATE.md) |
| `on` | What the page wants to hear, see the next table |

| Told to the page | When |
| --- | --- |
| `on.point(hit)` | The mouse is over another thing, or over none (`null`) |
| `on.choose(hit)` | A thing was clicked or tapped, or nothing (`null`). Answer with `stage.choose` |
| `on.taken()` | A hand has moved the eye |
| `on.world(id)` | Another world is on show, or none (`null`) |
| `on.failed({ id, name, reason })` | A world broke or could not be loaded: once for each |
| `on.lost()` | The graphics card gave up. Make a new stage or tell it in words |

A `hit` is `{ id, kind, x, y }`: the name of the thing, the part of the name before the colon, and where it is in the picture in pixels. A surprise also brings its `words`.

| Call of the page | What it does |
| --- | --- |
| `stage.world(id)` | Changes to this world. The promise answers with the world that is on show then. It fails only for a name that is not in `worlds` |
| `stage.current` | The world on show: `id`, `name`, `about` and `legend`, or `null` |
| `stage.show(state, { flows, moments, fast, finished })` | New facts. No `moments` and other facts: a jump. `fast`: a day is being played. `finished`: only with another project |
| `stage.setLook(look)` | `dark` or `light` |
| `stage.point(id)` | The page points at a thing, for example from a list. `null`: at nothing |
| `stage.choose(id)` | This thing is chosen now and stays marked. `null`: none |
| `stage.next(step)` | The next thing (1) or the last one (-1) around the last tap, for fingers. Answers with its `hit`, with `i` and `of`, or with `null` |
| `stage.go(id)` | Flies to a thing, a day or `done`. `null`: home |
| `stage.follow(id)` | Stays with a thing that moves. `null`: home |
| `stage.finished(ids)` | Lights up these finished tasks. `null`: none |
| `stage.where(id)` | Where a thing is in the picture now: `{ x, y, r, seen }`, or `null` |
| `stage.info()` | Numbers for looks and tests: `world`, `fps`, `quality`, `ratio`, `pictures`, `calls`, `triangles`, `geometries`, `textures`, `programs`, `labels`, `things` and `mode` |
| `stage.dispose()` | The end: everything is freed |

A double click or a double tap on the same thing flies there, or stays with it when it is an agent. The stage does this by itself.
