# Hornbook guide: write your own world

A world shows the work of a project as a small 3D scene in [Fun mode](ui-fun-mode.md#watch-it-as-a-3d-world). hb brings six. This page shows how you make one of your own, share it as a git repository, and add a world that somebody else shared.

A world is a folder with a JavaScript file that draws with [three.js](https://threejs.org), a picture and a name. An agent can write one for you: give it this page and tell it what you would like to see.

## From nothing to a shared world

You need `hb`, Node.js 24 or newer, git, and a browser that can draw 3D. You need no project and no copy of hb's source until step 9. The example makes a pond with lanterns.

1. **Make the folder.** `hb world new pond` puts a complete small world into the new folder `pond`. It also prints where the handbook lies on your computer: `WORLD.md` tells everything a world can do, and `STATE.md` beside it lists every fact a world is told. Read the first page of each now, and the rest when you need it.
2. **Look at it.** `hb world look pond` prints an address on this computer, `http://127.0.0.1:` with a number. Open it and leave the command running. You see your world with an invented bakery as its project. In the panel at the top, choose a **Moment**, a dark or a light **Look**, and **Play a day**.
3. **Change it.** Open `pond/index.js`. Find the shapes near the top and change one, then load the page again: it always shows what you saved last. Go on with one thing at a time: the ground, the stations, the tasks, the agents, the landing, the finished work. Change `legend` with them, because it explains your signs to people.
4. **Look at the hard moments.** Choose **Something failed**, **A big pile of work** and **A project just begun**. A person should see within a second what is wrong and what waits for them. Make the window as narrow as a phone too.
5. **Check it.** In a second terminal, `hb world check pond` reads your files, plays every moment to your world and says in plain words what to change. Repeat it until it finds nothing that must be changed. It does not see the picture, so step 4 stays yours.
6. **Take its picture.** Add `?picture=1&size=640x400&moment=busy` to the address of step 2. Your world now stands alone in the upper left corner, 640 pixels wide and 400 high. Wait until it is drawn, take a screenshot of that part, make it 320 × 200 pixels, and save it as JPEG with at most 25 KB over `pond/thumb.jpg`. Until you do, your world wears the picture of the example.
7. **Give it a name.** Write into `pond/world.json` what it is called, with at most 24 letters, and one sentence about it, with at most 90: `{ "name": "Lantern pond", "about": "Tasks float as lanterns from leaf to leaf." }`. Run the check once more.
8. **Add a licence and make a repository.** Put a file named `LICENSE` into the folder; [Licences](#licences) says which. Then run `git init`, `git add .` and `git commit -m "Lantern pond"` in the folder. To share it, push it to any git host. Your folder may also hold a `README.md`: notes are not part of the world.
9. **Add it to a project.** In a folder where a project uses hb, run one of these, then `hb upgrade`:

   ```sh
   hb component add pond worlds --local ./pond            # a folder in the project
   hb component add pond worlds --git your-name/pond      # a repository on GitHub
   hb component add pond worlds --git https://git.example.org/you/pond.git
   ```

10. **See it.** Open **Fun mode** in `hb ui`, or load it again if it is open. **Worlds** at the top lists your world before those of hb and says where it comes from.

For somebody else, sharing is the address of the repository and steps 9 and 10.

## What a world may do and what not

A world gets the facts of the page and draws them. It runs in a closed frame of the browser, and that frame, not the good will of its author, keeps the limits:

- It cannot reach the internet, the panel, your files or anything the browser has stored.
- It cannot start, stop or change work.
- It loads the library `three`, the files of its own folder and the small helpers of the stage, and nothing else.
- When it breaks or gives no sign for ten seconds, the plain page is back. A world made to keep the browser busy without end can still make the page stand still; close the tab then.

The folder may hold `.js`, `.jpg` and `.png` files and `world.json`, together at most 1 MB. Notes (`.md`, `.txt`), files whose name begins with `LICENSE` or `LICENCE`, tests (`.test.mjs`), the folders `pics` and `critic`, and names that begin with a dot may lie beside them and are left out. The build refuses every other kind of file, a link that leads out of the folder and a folder over 1 MB, and names what is wrong.

## Before you add a world from somebody else

You add a world to your project as you add code. Look at it first, in the closed frame:

1. `git clone <address> stranger` in an empty folder.
2. `hb world look stranger`, open the address, choose a few moments and play the day.
3. Read what `README.md` and `LICENSE` say.

The clone and the world in it take the name `stranger` only for this look. Do not run `hb world check` on a world you do not trust. The check runs the code of the world outside the frame, and it is a help for authors, not a wall. For the same reason `hb validate` plays only a world whose folder lies in your project; one from git is only read, and the result says so.

An unpinned world is taken in its newest state at each `hb upgrade`. To stay with the one you looked at, name its commit in full; `git -C stranger rev-parse HEAD` prints it:

```sh
hb component set pond source '{"type":"git","repo":"your-name/pond","commit":"<the full commit id>"}'
```

For a repository that is not on GitHub, write `"url":"<address>"` in place of `"repo"`.

## Licences

A world from git needs a licence file in its folder or in the folder of its repository, or the build refuses it.

- **These pass:** MIT and Apache-2.0. hb recognises both by their text. BSD-2-Clause, BSD-3-Clause and ISC pass too, once the project that adds the world names the licence, because hb does not recognise their text: `hb component set pond license '"ISC"'`.
- **Any other licence** needs a decision of the project that adds the world, written down with its reason: `hb component set pond licenseDecision '"CC-BY-4.0, used unchanged and credited in its README"'`.
- **Pictures have licences too.** Use what you made yourself, or what its author lets others share. Say in the `README.md` where each picture comes from, for example: `sand.jpg: photo by A. Example, CC0, from <address>`. A picture under another licence than your code belongs in your licence file as well.

## Several worlds in one repository

When the folder itself holds an `index.js`, it is one world, and its name in the address is the id you gave the component. Otherwise each folder directly in it that holds an `index.js` is a world with the name of that folder, and what lies beside those folders is left out. `hb world look` and `hb world check` take such a folder too. If the worlds lie deeper, add `--path <folder>` to `hb component add`.

A name may hold the letters a to z, digits, `-` and `_`. The names of the worlds that come with hb stay taken, also while those are off, and two added worlds cannot share a name: the build names both, and you rename one.

## In your project

- **Size:** the release holds a copy of each added world, so each adds up to 1 MB to your repository.
- **Who sees it:** only the project that added it offers it. The six worlds of hb need `fun-worlds` switched on; an added one does not.
- **Changes:** Fun mode shows the copy in the release. What you change in the folder shows after the next `hb upgrade`.
- **Off and away:** `hb component disable pond`, `hb component enable pond` and `hb component remove pond`, each followed by `hb upgrade`.
- **Checked:** `hb validate` checks every added world and says each fault with what to do.
- **Not offered?** A world without a right `world.json` or without `thumb.jpg` is not in the list; `hb validate` says what is missing.
