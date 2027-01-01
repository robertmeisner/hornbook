# How to write a world

The Live view of `hb ui` can show the work of a project as a small 3D world. A **world** is one folder with one file that draws. This page tells everything you need to write one, and it
expects no knowledge of Hornbook. You need some JavaScript and a little [three.js](https://threejs.org), the 3D library that lies beside the stage in `three/`.

Three parts work together:

- The **page** knows the facts and says them in words. It also decides which world is shown.
- The **stage** (`stage/stage.js`) owns the picture, the clock, the eye, the labels and the pointer. It draws one world at a time.
- The **world** gets the facts and puts things into the picture. Nothing else is its business.

The stage and the world run in a closed frame. A world from a stranger can draw there and do nothing else: see "The rules of the frame".

The Live view of `hb ui` offers the worlds that come with hb for every project once one project of the panel has switched them on, and a world of your own to every project that adds it. While you write one, the
look page of the next chapter is quicker. How a finished world is shared, and how one from somebody else is added, is told in the guide: `hb guide ui-fun-worlds`.

All worlds are told the same facts in the same form. [STATE.md](STATE.md) lists them: read its first page before you go on.

A world that comes with hb can also be asked to show **several projects at once**. The facts keep their form, and there are more of them: several hundred open tasks, numbers such as `mill:BK-12`, and tasks at Landing that belong to
another landing than the one you are told. "Several projects at once" in STATE.md lists what is different, and the moment `several` of the look page shows it. A world that a project added shows that project only.

## Your first world

You need `hb`, Node.js 24 or newer, and a browser that can draw 3D. You need no project, no copy of hb's source, no account and no connection to the internet. Any folder will do.

1. Run `hb world new harbour`. It makes the folder `harbour/` with a copy of the [example](worlds/_template/index.js): a complete world in one file of about 120 lines, where plates
   are stations, boxes are tasks, cones are agents, a tower is the landing and small stones are finished work. The name of the folder becomes the name in the address: letters a to z,
   digits, `-` and `_`.
2. Run `hb world look harbour`. It prints an address on this computer. Open it: there is your world, in the same closed frame as on Live.
3. Change one shape in your `index.js` and load the page again. Then change another.
4. Let the check read and play your world: `hb world check harbour`. It says in plain words what to change.
5. Add `?picture=1&size=640x400&moment=busy` to the address: now your world stands in the upper left corner, 640 × 400, without labels and without the panel. Take a picture of that part
   of the window, make it 320 × 200 pixels and save it over the `thumb.jpg` you copied. A browser is enough for that: `hb guide ui-fun-worlds` has the few lines that shrink a picture.
6. Write into the `world.json` you copied what your world is called, `name` with at most 24 letters, and one sentence about it, `about` with at most 90. Live shows both beside
   the picture where a person chooses a world. If you like, add a quiet background that is heard under your world: `"sound": "water"`. There are six:
   `water`, `paper`, `city`, `space`, `wood` and `morning`. Without one your world has no background, and its events are heard all the same.

To see it on Live, add it to a project: `hb component add harbour worlds --local <folder>`, then `hb upgrade`. An open page shows it when it is loaded again.

The look page shows the invented bakery of [sample.js](sample.js). You choose the moment on the page or in its address, for example `?moment=busy`. The page answers only this computer.
For a folder with several worlds in it, each in a folder of its own, `hb world look` and `hb world check` take them all:

| Word in the address | What it does |
| --- | --- |
| `world` | The name of the folder, where there are several worlds |
| `moment` | `quiet`, `usual` or `busy`; `needed`: one thing waits for the person and nothing went wrong; `failed`: things went wrong; `begun`: one task and nothing finished; `past`: an hour that has passed; `pile`: far more open tasks than in the busy hour; `several`: two projects as one picture, with several hundred open tasks; `day`: one day that plays by itself |
| `look` | `dark` or `light` |
| `calm` | `calm=1`: the eye does not go for a flight by itself, good for pictures |
| `still` | `still=1`: as for a person who wants less motion |
| `picture` | `picture=1`: only the world, for your `thumb.jpg`, with the eye at rest. A red or amber label that must be seen stays, so choose a moment without one, such as `quiet` or `busy` |
| `size` | `size=640x400`: a small picture for a slow computer |

## The rules of the frame

The frame has no network, no storage and no way to the page around it. That protects everybody who tries a world made by somebody else, and it sets the rules:

- A world imports `three`, the files of its own folder, and the small files in `../../stage/kit/`, and nothing else. `../../stage/kit/ease.js` holds number helpers and needs no
  browser, so your own files and their tests can use it. A file in a folder of your own needs one `../` more.
- It asks for nothing: no `fetch`, no address on the internet, no storage, no `window`. Of `document` it uses only `document.createElement('canvas')`, to draw a picture of its own.
- A picture comes from your own folder: `new THREE.TextureLoader().load(new URL('./sail.png', import.meta.url).href)`.
- It starts no clock and listens to nothing: no `setTimeout`, no `requestAnimationFrame`, no `addEventListener`. Compare with `kit.now` instead. The stage tells you what is pointed at.
- Titles of tasks are written by people. Draw them as text and never use them as code or as a page.
- It makes no sound itself. The page around it plays a short sound for each event it tells and the background that `world.json` names, once a person has switched sound on.
  Your world can only ask for the sound of a page that turns, with `kit.sound('page')`.
- A world that throws an error, hangs, or draws nothing for ten seconds is closed, and the page says so.
- What a world says to the page is cut to plain text: the words of a surprise after 80 letters in `head` and 200 in `text`, a line of the legend after 300, the legend after 24 signs.
- The folder holds `index.js`, other `.js` files, `.jpg` and `.png` pictures, `thumb.jpg`: 320 × 200 pixels and at most 25 KB,
  and `world.json`: `{ "name": "Harbour", "about": "One sentence.", "sound": "water" }`, where `sound` may be left out. A background that hb does not know is not heard; the check
  then says which there are, and Live offers the world all the same. All together that is at most 1 MB. Without a right `world.json` and `thumb.jpg`, Live does not offer the world.
- Some things may lie beside them that are no part of the world: notes (`.md`, `.txt`), a licence (every name that begins with `LICENSE` or `LICENCE`), tests (`.test.mjs`), pictures from trying it out in folders named `pics` or `critic`,
  and whatever has a name that begins with a dot. The check does not count them, and your world may not load them.

**What the check does.** `hb world check` reads your files for these rules. Then it plays every sample moment, changes from one to the next and the whole day to your world, with a
stand-in for the drawing: on a wide page and on a phone, dark and light, and with reduced motion. It lists what must be changed and what would be better, and ends with 1 while something
must be changed. `hb validate` does the same with the worlds a project added; it takes the folder of a built release of that project, never the folder of a world. It does not see the picture, so a shader that fails, a picture file that is not there or an ugly colour is for you to find.

**What the check is not.** It is a fence and not the wall that the frame is. It finds what somebody does without thinking, and a stranger can hide things from it. So look at a world you
do not trust in the frame, with `hb world look`, and do not check it on your computer. `hb validate` only reads a world that a project added from git and does not play it.

## What a world is

`index.js` has one default export:

```js
import * as THREE from 'three';

export default {
  lens: { fov: [38, 52], near: 0.5, far: 900 },
  picture: { managed: true, shadows: false, exposure: 1, tone: THREE.NoToneMapping },
  legend: [{ sign: '■', means: 'A cube is an open task.' }],          // the check asks for three or more
  create({ THREE, renderer, scene, camera, kit, look, still, tall, finished }) { return new Harbour(); },
};
```

| Part | Must it be there? | What it is |
| --- | --- | --- |
| `create` | yes | Makes the world and answers with an object: see "What the stage calls" |
| `legend` | the check asks for it | Explains your signs to people, at least three: `sign` is one character, `means` one plain sentence |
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

`create` answers with an object. These are its calls. Four must be there: without one of them the stage does not show the world. Two more are for finished work. The stage can do
without them, but nobody would find a finished task, so the check asks for them.

| Call | Must it be there? | What it does |
| --- | --- | --- |
| `show(state, { work, flows, since, moments, past, fast, instant })` | yes | New facts, see [STATE.md](STATE.md). Note where things should go now and move them there in `frame`. When `instant` is `true`, everything stands there at once |
| `frame(dt, t)` | yes | Get one picture ready. `dt`: seconds since the last one, never more than 0.05. `t`: the same as `kit.t`. The stage draws the scene right after it |
| `things()` | yes | A list of what can be pointed at now, see "Things and labels" |
| `view(id)` | yes | Where to look from, see "The eye" |
| `finishedAt()` | the check asks for it | Where each finished task stands, see "Finished work" |
| `finished(ids)` | the check asks for it | Light up these finished tasks. `null`: none. Without it a search shows only rings and labels |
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

**These names belong to the stage.** All names of the table are taken in the object `create` answers with. A value of your own under one of them breaks the world, because the stage calls
it. It happens most easily with `finished`: `create` is given the finished work under that name, and `this.finished = finished` puts it where the stage looks for your call. Keep it as
`this.book`, as the example does. The same goes for `this.size`, `this.view` and `this.frame`. The check names such a clash.

**When a world breaks.** An error in any of these calls takes your world off the stage. The page is told once, with the name of the world, and the world that was shown before
comes back. If there was none, or it breaks as well, the picture stays empty. The full error stands in the console of the browser. A mistake in a shader is no error in this sense:
the thing is simply missing, and only the console tells why.

**When a world hangs.** A loop that never ends, or ten seconds without a picture, ends the whole frame: the page takes it away and says so. Most browsers run the frame beside the page,
which goes on meanwhile. A browser that runs both in one process stands still with your world, and then only closing the tab helps.

**Cleaning up is done for you.** When a world goes, the stage frees everything in the scene and everything given to `kit.own`.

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
| `kit.THREE`, `kit.scene` | As handed to `create` too, for a part of your world that is given only `kit` |
| `kit.marked(id)` | `true` when this thing is pointed at or chosen: make it a little bigger or brighter |
| `kit.sound(name)` | Asks the page for a sound at the moment something moves. `'page'`, a page that turns, is the only name; any other is dropped. The page plays it when sound is on and fewer than two other sounds began within the last second |

### Numbers

All but `kit.random` are also in `../../stage/kit/ease.js`, under the same names.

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
| `Cast.moving(actor)` | The same where you have no cast at hand: `import { Cast } from '../../stage/kit/cast.js'` |
| `kit.path(points, options)` | A way through points `[x, y, z]`, measured so that equal steps are equally long. `round: false` makes straight pieces. `per`: into how many pieces each stretch is cut, 14 if left out |
| `path.at(k, out)` | Writes the place at `k` of the way into `out`: 0 is the beginning, 1 the end |
| `path.ahead(k, out)` | Writes the direction of travel there |
| `path.length` | How long the way is |

**When `exit` is called.** Once for each thing, inside `cast.sync`, when the thing is not in the list any more. It is not called when everything stands there at once (`instant`) or with
reduced motion. When a task leaves because it was accepted, `finished.list` holds it already: `finished.get(key)` answers it with its number, so its last journey can lead to its own place. A
task can also leave for another reason, for example because it was closed. Then `finished.get(key)` finds nothing: answer `null`, and it fades away.

`place` is asked for a new thing at once, in `cast.sync`. So keep in `show` what it needs before you call that.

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
Light adds up: on snow or paper a red glow turns white, so give a failure there a solid red shape as well.

A `HemisphereLight` of three.js, the light from the sky and the ground, also shines on smooth and metal surfaces. Lower it when your scene has an environment map, because both then
fill the same shadows and the picture gets too bright.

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

**How a program ends.** One for `kit.light` ends with `lay(colour, strength)`, which mixes light in the way the look needs. One for `kit.solid` ends with `gl_FragColor = vec4(colour, 1.);`.
That colour stands on the screen as you write it: nothing converts it any more, and neither the look nor a lamp changes it. The colours above are right for that in both looks; a colour of
three.js is first turned with `kit.seen(colour)`. For a colour of your own, mix the dark and the light one with `uDay`.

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

With boats of your own, call `streams.set` with an empty list, so that the kit draws only the quiet lines. In `flows` a way is called `way:ready>build`, among your paths `ready>build`:

```js
for (const flow of this.flows) {
  const path = this.paths[flow.id.slice(4)]; if (!path) continue;    // a way you did not expect
  kit.travellers(flow.count, kit.t, 0.05, (k) => { path.at(k, this.spot); this.boats.add(this.spot); });
}
```

Keep the number honest: as many boats as tasks went there, and none where none did.

## Finished work

Every finished task has a place of its own in the world, in the order of `finished.list`. `state.done.listed` of them are finished at the moment that is shown. An earlier moment shows
fewer. The project may have more than are listed (`state.done.count`): draw those too, without a name. Leave room for some hundred more.

`finishedAt()` makes each one findable: people can point at it, and the eye can fly to it, to a day or to a search. It answers `null` or

```js
{ places, count: state.done.listed, size: 0.2 }
```

`places` is a `Float32Array` with x, y and z of each task in the order of the list, `count` how many of them are there, `size` how big one is.

The places may change later. The stage keeps none of them: it calls `finishedAt()` again whenever it needs a place, so answer with those of now, in the same array or in a new one. Keep the
order, and move a place only when your picture moves too, or people point beside the thing.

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
| `at` | Where it is: `{ x, y, z }`, in every picture. There it is found when somebody points |
| `along` | In place of `at`, for a long thing: a list of places |
| `size` | How big it is: its radius in the world |
| `anchor` | Where its label belongs, if that is not `at`. Give a thing that dances or circles one that rests: a label that must run after its thing blinks |
| `body` | What labels had better leave visible, as balls `[x, y, z, radius]`: for a whale or a train, which one circle does not cover. Every label but its own leaves the body of a thing called `extra:chosen`, also one that stood there before: use it, with `hidden: true`, for a chosen task that moves or grows |
| `side` | Where the label would like to stand: `left`, `right`, `above` or `below` |
| `label` | `false`: a label only when it is pointed at, chosen, or has an alarm. `true`: whenever there is room. Leave it out, and the stage decides |
| `rank` | How important the label is. Leave it out: the stage puts what matters first. Agents have 460, the landing 800 |
| `hidden` | `true` while it is not there |
| `words` | `{ head, text }`, only for a surprise of your own |

Name all of these, so that people find in every world the same things:

- each `station:…`, all ten, every task of `state.tasks` and every agent of `state.agents`
- `landing` while there is one; it may then stand for `station:landing`, which you leave out
- `needs` when `state.project.needsYou` is more than 0
- the ways, and `project:…` for each of `state.others`, small and far away

The stage does the rest. It writes the words, chooses who gets a label when there is not room for all, and keeps labels off each other and off the parts of the page. It also keeps them calm:

- When more than five tasks are in work at one station, its label speaks for all of them, for example "Building 11 · 11 agents", until the eye is near.
- Three or more stopped agents at one station share one red label, for example "4 agents stopped". A click on it opens their list.
- One thing that waits for the person says what to do and its name, for example "1 for you · Accept: Opening hours on the start page". On a phone it says the task's number in
  place of the name. Several say how many they are.
- Another project says why it needs a look, for example "1 agent stopped, 1 for you".
- An open task tells its number only from near, or when it is chosen.
- While your world answers `quiet`, only the alarms, the landing and what is chosen or pointed at keep their labels.
- While finished work is lit, only the lit things and the alarms have labels.

## Showing the facts

- **Quiet, usual and busy look different at first sight**, by the number of things, by motion and by light. Every difference is a fact. When `work` is 0, the world rests and nothing pretends to work.
- **An agent shows without words that it works** (`life`), at what (`kind`) and how far it is (`step` of `steps`, empty for the past). One that stopped is red and still.
- **Show a stopped agent at the agent, never at its task.** In the past its task may have moved on.
- **A failure is seen first**: red, with a `pillar` over it and a `call`. What waits for the person gets a `call` in amber.
- **What waits and what is chosen are never lost in the crowd.** Every crowd and the kit's lights have a limit, and the first ones drawn keep their place. So draw what waits for
  the person first, then the chosen task, then the rest.
- **Each moment gets one small show**, at the place where it happened. `state` is the new one already, and tasks travel by themselves with a cast. While a day plays quickly
  (`fast`) up to 15 moments come in a second. `stamp` and `sparks` can take that. A big show leaves one out while the last still plays.
- **Many equal moments make one big show.** `nth` counts the moments of one kind at one place within a breath. Show number 1 large and the others small, or eight agents that stop in
  one second become one white spot. An agent that ended is no longer in `state.agents`, but your cast still knows where it was. Leave out a kind of moment you do not know.
- **It grows with the work.** Try no agent and twenty, one task and four hundred: a pile looks like a pile and still fits. Where hundreds of things stand, give each a simpler shape, so that the picture
  stays under the [limits](#limits). When there are more open tasks than you can draw, a sign says how many are not drawn, and `things()` still names them all:
  `new LeftOut(kit, at, text)` from `../../stage/kit/left-out.js` is that sign, and the copied example makes its own. On a phone it says only the number.
- **Both looks are made**, not only the dark one. The light one is a page of pale lilac, not white fog.
- **In reduced motion nothing travels, sways or pulses**, and every fact is still there. The kit does this for you. Your own motion does it too if it follows `kit.t`.

## The eye

`view(id)` says where to look from. `null` asks for the first sight. It must hold the whole way from idea to version. Leave the upper left of a wide page free: the page may
write there what goes on.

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
- Draw equal things as a crowd and melt what stands still. Aim for at most 120 draw calls and 400,000 triangles in the fullest picture; the check counts both.
- Make no new objects in `frame`: keep places and matrices and use them again. Large see-through surfaces cost the most.
- A world should be made in less than a second. Aim for 50 pictures a second in the busy moment on a computer without a large graphics card, with `busy` under 25.
- `fun.stage.info()` in the browser's console of the look page tells these numbers. They are listed in the last chapter.
- Write it so that somebody else can go on: files by theme, none over 600 lines, no line over 160 characters.

## Is it finished?

1. `hb world check` with your folder finds nothing that must be changed.
2. The quiet, usual and busy moments look different at first sight.
3. One sees the way from idea to version, where much goes, where it piles up and what goes back.
4. In the failed moment the failure, the stopped agent and what waits for the person are seen within a second.
5. A project that has just begun looks like a promise and not like a hole.
6. The day plays without jumps, and finished work grows.
7. Everything named above can be pointed at, with a mouse and with a finger.
8. It works on a wide window and on a phone, dark and light, and in reduced motion.
9. After ten changes to another world and back, `geometries`, `textures` and `programs` of `fun.stage.info()` are as before.
10. The legend explains every sign, and `thumb.jpg` shows the world at its best, without the page around it.
11. There is a small surprise or two, and each tells something true.

## For the page: how the stage is used

A page shows the worlds in a frame of its own document, `frame.html`. The page's side of it is `stage/door.js`. It has the calls and events of the stage, so the page does not notice that
the picture is somewhere else.

```js
import { makeDoor, hasWebGL } from './stage/door.js';
import { finishedWork } from './stage/finished.js';

const worlds = [{ id: 'harbour', name: 'Harbour', about: 'One sentence.', file: './worlds/harbour/index.js' }];
const stage = makeDoor({ frame, address: './frame.html', worlds, finished: finishedWork(tasks), on: { failed: ({ name, reason }) => tell(name, reason) } });
stage.show(state, { flows, moments: [] });
await stage.world('harbour');
```

`frame` is an empty `<iframe>` with a `title` that you have put into the page. `hasWebGL()` answers whether this browser can draw 3D at all. Ask it first.

`makeStage` of `stage/stage.js` draws into a canvas of the page itself. Use it only for worlds you wrote yourself, for example in a test: there nothing holds a world back. The page
then needs the import map that stands in `frame.html`. Both take these options:

| Option | For which | What it is |
| --- | --- | --- |
| `worlds` | both | The worlds there are: `{ id, name, about, file }`, where `file` is the address of the `index.js`. `makeStage` wants `load` in place of `file`: a function that answers with the promise of an `import` |
| `look` | both | `dark` (if left out) or `light` |
| `still` | both | `true` for reduced motion |
| `calm` | both | `true`: the eye does not go for a flight by itself, good for pictures |
| `walls` | both | Which parts of the page lie over the picture: a selector, `[data-wall]` if left out, or a function that answers with elements or rectangles. Labels keep off them |
| `finished` | both | The finished work, made with `finishedWork(tasks)`: see [STATE.md](STATE.md) |
| `on` | both | What the page wants to hear, see the next table |
| `frame` | `makeDoor` | The `<iframe>`. The door closes it, fills it and in the end removes it |
| `address` | `makeDoor` | The address of `frame.html` |
| `patience` | `makeDoor` | After how many milliseconds without a sign or a picture the frame is taken away: 10,000 if left out |
| `clock` | `makeDoor` | For tests: `{ now, every }` in place of the clock of the browser |
| `canvas` | `makeStage` | The `<canvas>`. The stage listens to its pointer, its wheel and its size |
| `labels` | `makeStage` | An empty element that lies exactly over the canvas. The stage fills it. Let the pointer pass through it (`pointer-events: none`) |

| Told to the page | When |
| --- | --- |
| `on.point(hit)` | The mouse is over another thing, or over none (`null`) |
| `on.choose(hit)` | A thing was clicked or tapped, or nothing (`null`). Answer with `stage.choose` |
| `on.taken()` | A hand has moved the eye |
| `on.world(id)` | Another world is on show, or none (`null`). It also comes after `on.failed` and names the world that is on show then |
| `on.failed({ id, name, reason })` | A world is gone: once for each. `reason` is a word of the next table. From `makeStage` it is the message of the error. `id` and `name` are `null` when no world was there yet |
| `on.lost()` | The graphics card gave up, or cannot draw 3D |
| `on.sound(name)` | The world on show asks for a sound: `page`, a page that turns. From `makeStage` it is the name as the world gave it |

A `hit` is `{ id, kind, x, y }`: the name of the thing, the part of the name before the colon, and where it is in the picture in pixels. A surprise also brings its `words`. The red label
that several stopped agents share is `stops:` with the station, such as `stops:ready`: open the list of the agents that stopped there.

| Reason | What happened, and what the page does |
| --- | --- |
| `threw` | The world could not be loaded or threw an error. The world shown before comes back in the same frame, if there was one |
| `silent` | The frame gave no sign of life for ten seconds: the world hangs. The frame is gone |
| `empty` | The frame lives, but no picture was drawn for ten seconds. The frame is gone |
| `left` | The frame was led to another address or loaded anew. The frame is gone |

When the frame is gone, and after `on.lost`, this door is at its end. To show a world again, make a new `<iframe>` and a new door, and tell it the facts anew.

| Call of the page | What it does |
| --- | --- |
| `stage.world(id)` | Changes to this world. The promise answers with the world that is on show then, or `null`. It fails only for a name that is not in `worlds` |
| `stage.current` | The world on show: `id`, `name`, `about` and `legend`, or `null` |
| `stage.show(state, { flows, since, moments, fast, finished })` | New facts. No `moments` and other facts: a jump. `fast`: a day is being played. `finished`: only with another project |
| `stage.setLook(look)` | `dark` or `light` |
| `stage.point(id)` | The page points at a thing, for example from a list. `null`: at nothing |
| `stage.choose(id)` | This thing is chosen now and stays marked. `null`: none |
| `stage.next(step)` | The next thing (1) or the last one (-1) around the last tap, for fingers. Answers with its `hit`, with `i` and `of`, or with `null`. **Through the frame the answer comes later**: a promise |
| `stage.go(id)` | Flies to a thing, a day or `done`. `null`: home |
| `stage.follow(id)` | Stays with a thing that moves. `null`: home |
| `stage.finished(ids)` | Lights up these finished tasks. `null`: none |
| `stage.where(id)` | Where a thing is in the picture now: `{ x, y, r, seen }`, or `null`. **Through the frame the answer comes later**: a promise |
| `stage.info()` | Numbers for looks and tests: `world`, `fps`, `busy` (the share of the browser's time in percent), `quality`, `ratio`, `pictures`, `drawn`, `calls`, `triangles`, `geometries`, `textures`, `programs`, `labels`, `things`, `mode` and `card` (the graphics card as the browser names it). Through the frame they are those of its last sign of life, about a second old |
| `stage.dispose()` | The end: everything is freed, and the door also removes its frame |

A double click or a double tap on the same thing flies there, or stays with it when it is an agent. The stage does this by itself.

### What holds a world in the frame

- **The frame.** The door opens it with `sandbox="allow-scripts"`. So it has no origin, and nothing of your page, its storage or its cookies.
- **The headers.** Your server sends them with `frame.html`, with the page around it and with the files of the worlds. `headersOf(path, { origin, base, page, worlds }, html)` in
  `tools/policy.mjs` answers with those that belong to a file, and `src/world-look.mjs` shows how a server uses it. Without them a world could reach the network. Give it `path` as
  your server has understood it, without `..` or `%2e`: any other spelling gets no policy.
- **The messages.** What may pass is listed in `stage/messages.js`. The door makes every message anew and drops what is not on the list. Do not listen to the messages of the window
  yourself.
- **The list of connections.** A browser can open a connection ahead of time, for a link or for an address the frame is being led to, and does not ask the policy about it. The header
  `connection-allowlist` that `headersOf` sends with `frame.html` forbids it: only your own server may be reached. Chrome 153 knows this header, other and older browsers may not.
- **What is taken away.** Some calls between browsers do not ask the headers, so `stage/frame.js` removes them before a world is loaded. A world could get them back from a frame inside
  the frame. Trusted types, a protection of the browser, forbid making one out of text. A browser without trusted types lacks this one part. `stage/frame.js` also refuses every link
  element, and what could make one from text, so that a browser without the list of connections opens nothing for a link.
- **What is left without the list of connections.** A world can lead its frame, or a frame inside it, to an address of its choice. The policy stops the page there from being loaded, and
  the door takes a frame that was led away. But the browser may already have looked up the name of that server and opened one connection to it, without a request. The name itself can
  carry a few words out. What a world knows is what you tell it with `stage.show`: tell it nothing that must stay secret.

Two things to know as the page:

- Keep the frame in sight. A browser draws nothing in a frame that is hidden with `display: none`, and after ten seconds that looks like an `empty` world. A hidden tab is no problem.
- The door takes away a world that hangs, as long as the browser gives the frame a process of its own. Where it does not, the page hangs together with the world.
