---
name: sprite-naming
description: Use when adding or renaming sprite image files under assets/sprites in a 2D game project.
---

# Sprite naming

Sprite files under `assets/sprites` use lowercase kebab-case names with a `.png`, `.webp` or `.jpg` extension, such as `hero-idle-01.png`.

Run the check from the project root before committing sprite changes:

```bash
node .claude/skills/sprite-naming/check-sprite-names.mjs
```

It exits 0 when every name follows the rule, and 1 when it lists the names that do not. A missing `assets/sprites` folder passes.
