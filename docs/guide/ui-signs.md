# Hornbook guide: hb ui signs of work happening now

Every hb ui view can use the same few signs to show that something is moving right now, so a sign always means the same thing. The page frame carries them; each view adopts them in its own change.

Records (Decisions, Documents, Setup and Improvements) use none of them, except Setup's waiting place below.

- **Pulsing dot**: a small dot that pulses softly beside anything in progress. It always sits beside a word, so colour and motion are never the only signal. The top bar's `N running` counter shows it while one or more runs are counted, and a still dot when none run (`0 running`), when only paused runs remain, or when the run list cannot be read. Markup: `<span class="live-dot" aria-hidden="true"></span>` before the word.
- **Counting clock**: a time that keeps counting up each second without a reload, in the one duration form every page uses (`45 s`, `1 min 05 s`, `2 h 03 min`, DH-1766). A clock started 65 seconds ago shows `1 min 05 s`, and a second later `1 min 06 s`. Markup: `<time class="ticking" datetime="<start, ISO 8601>">…</time>`; the page's script then updates its text from its start time. Screen readers do not announce each tick (the clock is marked `aria-live="off"`), and a clock whose start cannot be read keeps the text the server wrote. Only a page that holds a counting clock carries this script.
- **Attention highlight**: one short pulse around something waiting for a person, when the page loads. Class `attention`.
- **Waiting bar**: a thin bar with a band sliding across it where a page waits for data. Class `waiting-bar`, placed beside the words that say what is awaited.
- **Waiting place** (DH-1686): where a read is still running, the waiting bar over one line that says what is awaited, a counting clock from the read's start and a countdown to the page's next look (`<time class="countdown" datetime="PT5S">5s</time>`, which counts down from the page's load and stops at `0s`). The Metrics report and Model comparison, a task pane's history or code-review advice, and Setup's places that wait for `hb doctor` use it; each page keeps its own reload of every 5 seconds.

A person whose system asks for less motion (the `prefers-reduced-motion: reduce` setting) sees no animation: the dot, the highlight and the waiting bar stand still, and the words and the counting clocks stay.
