# Hornbook image prompts

Mode: built-in image_gen. Actual underlying model is not reported. Stage names: groom, build, review, integrate, verify, accept. Redraw the hero manually when these change.

## Generation record

Five built-in image generation calls were made; the task cap is 12. Original outputs are retained under the image tool’s `generated_images` directory. Selected PNGs are byte-for-byte copies; no postprocessing was applied. The earlier social prompt below was planned but not called.

| Call | Prompt | Result | Dimensions | Original identifier | SHA-256 |
|---|---|---|---|---|---|
| 1 | `logo` | Superseded draft | 1254 × 1254 | `exec-00ea8458-a6db-4f20-bfec-ed575678a158.png` | `e421e6b36876fdf936a5318bb80253a5741daa1359e1e6bd6d06b69766fd4cd9` |
| 2 | `hero` | Superseded draft | 2172 × 724 | `exec-37360b71-3f27-4626-a18a-c660c014ad37.png` | `78e50fb82cea533d157c7b503a43c6780d6b4f6368a274d5c8310f5e04e5b5ef` |
| 3 | `logo-v2` | Selected: `docs/assets/logo.png` | 1254 × 1254 | `exec-02436b3a-d6f0-4b96-915b-58d4c9a68c8a.png` | `80ccda2127590fae7a43c33cd5d4f83047ced9e3863032722a8b9b52dd43a7dd` |
| 4 | `hero-v2` | Selected: `docs/assets/hero.png` | 2172 × 724 | `exec-15d47c10-a298-4455-98a3-84621474e248.png` | `36191e4ed49b7ce622a69fbfe2d5e643eafebf0ace90a2df2546703612012b76` |
| 5 | `social-preview-v2` | Selected: `docs/assets/social-preview.png` | 1774 × 887 | `exec-ddeaf5d5-12c0-48d9-bba3-0d1c50f740c7.png` | `fbb8f606ce2879d09cabba2b10ec1ae84be4b15813cfe521a10707ea3a17a3aa` |

## logo

Use case: logo-brand. Asset: original Hornbook project logo, square 1024 by 1024 PNG. Create a polished, distinctive, simple emblem of a historical hornbook: a single rectangular wooden primer board with a short handle at the bottom, a warm ivory reading surface, and the exact lowercase letters "hb" as the only text. Large custom drawn letterforms, sturdy and highly legible even as a small app icon. Modern editorial identity, precise flat shapes, exceptionally clear silhouette, balanced negative space. A solid deep ink navy square background; restrained warm wood amber and ivory, no complicated grain. The board is front-facing. No animal horns, no animal, no robot, no shield, no lock, no third-party logos, no watermark, no extra text. One finished logo, not a contact sheet or mockup.

## hero

Use case: ads-marketing. Asset: wide horizontal README hero for Hornbook, about 3:1 aspect ratio. Use the supplied Hornbook logo as the identity and palette reference. Create an elegant editorial illustration of a task moving through a compact delivery harness, a single left-to-right path with six simple paper-and-wood stations and clear arrows between them. The six exact labels, in order, are "groom", "build", "review", "integrate", "verify", "accept". Give every label clear readable typography and generous space. Restrained ink navy background, warm amber structure and ivory paper; crisp original geometric illustration consistent with the logo, subtle material depth but no visual clutter. Distinct small symbols suggest organizing, making, examining, combining, checking and completed delivery. It should feel crafted and useful, with strong hierarchy at README width. No mandatory adjudication station, no other words, no third-party logos, no watermark, no robot or fake application screenshot. One finished banner.

## social (planned; not called)

Use case: logo-brand. Asset: Hornbook repository social preview, exactly 2048 by 1024 pixels, 2:1 aspect ratio. Use the supplied original logo as the identity reference and preserve its distinctive handled wooden hornbook and hb letterforms. Compose a spacious polished brand card on the same solid ink navy background, with the logo to the left and the exact word "Hornbook" in large elegant custom lettering to the right. Warm amber and ivory accents, crisp contemporary editorial identity, excellent thumbnail readability. The only text is Hornbook and the hb already inside the logo. No tagline, no third-party marks, no watermark, no screenshots. One finished image.

## logo-v2 (transparent premium direction)

Use case: logo-brand.
Asset: a premium original identity mark for Hornbook, transparent PNG, one finished logo.
Art direction: the meeting of a Renaissance printer's personal device and a precise contemporary design studio. A bespoke interlocking lowercase h and b is the design itself, not type placed on a rectangular board. Let their shared upright subtly continue into the short pierced handle of a historical hornbook. Invent an elegant compact silhouette, warm muted antique brass, strong flowing calligraphic geometry, restrained fine incised detailing inside broad readable forms. Carefully balanced negative spaces and beautiful custom letterforms. Sophisticated, quietly ingenious, timeless, crafted rather than cute. Keep the outline bold enough for a 32-pixel mark; fine detail secondary. Two-dimensional emblem, not a realistic object or app icon.
Composition: centered, generous transparent margin, square format. Authentic alpha transparency around and within the mark; no colored square, tile, paper rectangle, checkerboard pattern, glow, drop shadow or background. Use a medium-rich antique bronze/brass body with subtle tonal variation so the silhouette reads on both white and dark navy. The only letters are the integrated lowercase "hb". No wordmark yet, no other text.
Avoid the previous drafts' clip-art plank and chunky printed hb. No stock icons, tools, shields, robots, animal horns, ornamental crest, third-party marks, watermark or mockup. Design a new distinctive silhouette rather than repeating the old board.

## hero-v2 (transparent editorial direction)

Use case: ads-marketing.
Asset: wide editorial hero for the Hornbook AI delivery harness, transparent PNG, about 3:1 aspect ratio.
Reference: the supplied image is the approved identity direction, an original engraved brass hb monogram. Preserve that distinctive monogram shape and the refined antique-brass palette; do not recreate the old cartoon board.
Create a sophisticated editorial composition with exceptional typography and negative space, as a leading design studio might marry a printer's colophon with a contemporary systems drawing. Small monogram at the left, the exact word "Hornbook" in an exquisite substantial custom serif beside it. Beneath, one continuous fine brass ribbon travels left to right through six precisely aligned small circular junctions, with occasional graceful interlacing curves that suggest assembling a coherent structure. The ribbon is one visual story rather than six separate icons. Label the six junctions exactly, in order: "groom", "build", "review", "integrate", "verify", "accept". All six labels must be clearly readable and comfortably spaced. Use restrained architectural precision, subtly engraved edges, a few beautifully placed tiny register lines. A rich but quiet, genuinely original visual identity, not a collection of stock icons.
Only antique-bronze and warm brass foreground marks, with a few ivory internal highlights; medium-dark bronze lettering readable on white and navy. Genuine transparent alpha around all lettering and linework: no background panel, no paper sheet, no colored tile, no black backdrop, no checkerboard image, no halo or drop shadow. Spacious horizontal composition, strong hierarchy at README width.
No six cards, no tool clip-art, no shield, no box, no robot, no fake screenshot, no extra labels, no mandatory adjudication step, no third-party branding or watermark. One finished banner.

## social-preview-v2 (transparent brand signature)

Use case: logo-brand.
Asset: sophisticated Hornbook repository social preview, precisely 2:1 aspect ratio, target 2048 by 1024 pixels, transparent PNG.
Reference image role: identity reference, preserve its original engraved antique-brass hb monogram shape, pierced hornbook handle, interlocked letters and craftsmanship.
Create a spacious horizontal brand signature: large monogram at left, exact word "Hornbook" prominently at right in beautifully drawn refined substantial Renaissance-inspired serif lettering. A cultivated contemporary publisher's identity, not a video-game crest. Balance the logo and wordmark optically, generous empty space, exceptionally clear at small preview size. Antique-bronze and warm brass foreground with restrained engraved internal details, medium-rich tones visible on white and dark navy. Avoid cartoon material or glossy inflated 3D. Keep everything elegant, precise and purposeful.
Use genuine transparent alpha around the entire signature and in letter counters, no rectangular background or colored tile, no checkerboard pattern, no backdrop, no shadow or glow. Exact full canvas aspect ratio 2:1.
Only text: "Hornbook", and "hb" within the reference monogram. No tagline, border, badge, extra icons, third-party marks, personal information, watermark or mockup. One finished horizontal signature.

The generation ledger also preserves the exact submitted prompt for every call and its SHA-256. Its reservedAt values retain the timestamps written before the requests; reservation order is recorded by the coordinating operator, not claimed as an independently authenticated immutable audit.
