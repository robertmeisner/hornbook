# Hornbook guide: the look of hb ui

hb ui carries six colour-graded photos of its own for its views and serves them itself, so the page still fetches nothing from the internet. This page says where the photos come from, who took them and under which licence.

## The photos

- hb carries six scenes, each in a dark and a light grade, in `src/ui-assets/`. hb ui serves them itself at `/hb-ui/photo/<name>`, so the page still fetches nothing from the internet, and any other name answers as a missing page.
- Each scene serves one family of views, named in credits.json: figure for Overview and Pipeline, trails for Tasks and Decisions, tunnel for Workflows and runs, dancer for Documents, Manual and Help, prism for Metrics and Improvements, and horizon for Setup and All projects.
- They are free photos from Unsplash under the Unsplash License, cropped to a wide band and colour-graded for hb ui. `src/ui-assets/credits.json` names each file's photographer and photo page and holds the ffmpeg recipe, so a photo can be graded again the same way.
- Help's Photos fold credits every photographer, and THIRD-PARTY-NOTICES.md lists the photos with their licence, which is not hb's MIT licence.
