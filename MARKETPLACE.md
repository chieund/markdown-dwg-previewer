# AutoCAD DWG & DXF Previewer for VS Code

**Open any `.dwg` or `.dxf` drawing straight in VS Code. No AutoCAD. No license. No conversion step.**

[![Planmind CAD — desktop CAD for AI](https://img.shields.io/badge/Planmind%20CAD-desktop%20app-5cd3ff?labelColor=0c1d44)](https://planmind.cc)
[![Join the Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/6y4P363VyB)

Someone sends you a DWG file. You don't have AutoCAD — or you do, but launching it just to
glance at a floor plan is absurd. Install this extension, double-click the file, and the
drawing opens in your editor: pan it, zoom it, turn layers on and off, flip between sheets,
export it as an image.

Works fully offline on Windows, macOS and Linux. Your drawings never leave your machine.

> ☕ **Free, open source, and kept up to date by one developer.** If it saved you an AutoCAD
> launch or a license, please consider supporting it:
> **[Buy me a coffee](https://buymeacoffee.com/bumkom)** — every coffee keeps the updates coming.
>
> [![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-Support%20this%20extension-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/bumkom)

![A multi-sheet architectural drawing open in VS Code: the floor plan seen through its viewport, with the title block and legend around it](assets/marketplace-sheet.png)

---

<p align="center">
  <a href="https://planmind.cc"><img src="assets/planmind-cad-128.png" alt="Planmind CAD logo" width="72"></a>
</p>

## Planmind CAD (desktop app)

Need an AI to work with drawings outside VS Code? **[Planmind CAD](https://planmind.cc)** is a
desktop app for Windows and Linux: open DXF/DWG, ask Claude or another AI app to measure, count,
find and edit, and save a copy without touching the original file.

Questions, bugs or feature ideas: **[join the Discord community](https://discord.gg/6y4P363VyB)**.

---

## Why people install it

**You received a DWG or DXF and can't open it.** No AutoCAD license, no trial signup, no
sketchy "free online DWG viewer" that wants you to upload a client's floor plan to a random
server.

**Your repository contains CAD files.** Site plans, panel layouts, machine drawings — review
them during a pull request without leaving the editor or asking someone to export a PDF.

**You just need to check one thing.** A dimension, a room label, which layer something sits
on. Ten seconds instead of a five-minute application launch.

**You're a developer working with CAD data.** Inspect the drawings your code parses, right
next to the code that parses them.

---

## What you get

![The Quantities panel: every layer with its colour, object count, length, area and hatch area, converted to feet, with a bold total](assets/marketplace-quantities.png)

![All 57 doors of a floor plan highlighted after picking the DOOR row in Quantities](assets/marketplace-locate.png)

![Find (Ctrl+F) zoomed onto the LOBBY label, with the inspector showing its layer, handle and position](assets/marketplace-find.png)

- **Instant preview** — double-click a `.dwg` or `.dxf` file, that's the whole workflow
- **DXF opens with no conversion at all** — DXF is the format this extension reads natively,
  so those files skip straight to rendering
- **3D models too** — `.glb`, `.gltf`, `.ifc` (BIM) and `.step` open in an orbitable 3D view with
  colour, transparency, wireframe and view presets; a DXF that holds 3D solids' faces and meshes
  offers a 3D view button right beside the 2D sheet. The IFC and STEP engines (~2 MB / ~7 MB)
  download once on first use, so the extension itself stays small.
- **Pan and zoom** — scroll to zoom toward the cursor, drag to pan, double-click to fit
- **Layer control** — show or hide any layer, with an entity count for each
- **Find (Ctrl+F)** — search text, attributes (part numbers, door tags — hidden ones too), block
  names, layers and object types across every sheet; jump from hit to hit with Enter
- **Click to inspect** — click any line of a block to select the whole block and see its layer,
  position, rotation, scale and attributes
- **Quantities** — count every block (`Door-900` × 14) and measure linework and area per layer,
  in the units the drawing declares (or the one you pick, when it declares none); shift-click a
  few objects to add up their length and area, and copy the table straight into a spreadsheet
- **Measure** — click two points for the distance and its ΔX / ΔY, or more points for the length
  and the area they enclose; clicks lock onto corners, so the number is exact
- **Readable on a dark canvas** — colours drawn for white paper (dark red, navy, black) are
  lightened just enough to stand out
- **Compare drawings** — *Compare with HEAD* (Git), *Compare with File…* or two selected files:
  added objects in green, removed in red, changed in yellow over their old shape, with a list of
  every change to step through (F7)
- **Multi-sheet drawings** — switch between Model Space and every Paper Space layout
- **Export to SVG or PNG** — drop a drawing into a document, ticket, or chat
- **Live reload** — the view refreshes when the file changes on disk, keeping your sheet, layers and zoom
- **Dark canvas** — drawings are shown on a dark background, as in AutoCAD
- **Fast on big drawings** — a 45,000-entity site plan opens in about two seconds, and
  reopening it is instant

---

## Quick start

1. Install the extension
2. Open a `.dwg` or `.dxf` file
3. There is no step 3

Nothing to configure. No converter to install. No account.

---

## FAQ

**Do I need AutoCAD installed?**
No. The DWG reader is built into the extension.

**Which AutoCAD versions are supported?**
R14 through 2020 and later (AC1014 – AC1032).

**Can I edit drawings?**
No — this is a viewer. Your files are opened read-only and are never modified.

**Are my files uploaded anywhere?**
Never. Everything runs locally inside VS Code. Drawings and models work with no internet
connection at all; the one exception is the one-time IFC/STEP engine download above, which is a
file download from a CDN — your files are never sent anywhere.

**Does it work with DXF files?**
Yes. `.dxf` files open directly and skip the conversion step entirely, so they load faster
than DWG. ASCII DXF is supported; binary DXF is not, and says so clearly instead of opening
blank.

**What if a file has the wrong extension?**
The format is detected from the file's own header, not its name, so a DWG saved as `.dxf`
still opens correctly.

**Is 3D supported?**
Yes — for 3D model files: `.glb`, `.gltf`, `.ifc` (BIM) and `.step` open in an orbitable 3D view.
A DWG/DXF drawing's own 3D content (3DFACE, MESH, 3D polylines) is offered as a **3D** button next
to the 2D sheet. `SOLID3D` (ACIS solids) inside DWG/DXF are still not converted; the toolbar names
them when they are present.

**Why does opening an IFC or STEP file ask to download something?**
The 3D geometry engines (web-ifc, OpenCascade) are large, so instead of bundling them into every
install they are downloaded once (~2 MB for IFC, ~7 MB for STEP) into the extension's storage after
you confirm. After that, opening these files works offline like everything else.

**A drawing looks incomplete — why?**
The toolbar shows a banner naming every entity type in the drawing that this viewer can't draw
yet — WIPEOUT and 3D solids are the common ones. Objects hidden in the file
itself — invisible attributes, hidden dynamic-block states — are left out on purpose, as in
AutoCAD. Please report drawings that look wrong.

---

## What it can draw

**2D — every DWG and DXF:**

| | |
|---|---|
| **Geometry** | LINE · CIRCLE · ARC · POLYLINE · LWPOLYLINE · SPLINE · ELLIPSE |
| **Fills** | SOLID · HATCH |
| **Text** | TEXT · MTEXT · ATTRIB — with fonts, alignment and rotation |
| **Blocks** | INSERT — nested, rotated, mirrored, scaled, and grid arrays (mirrored arcs, circles, polylines, text and hatches too) |
| **Dimensions** | DIMENSION — drawn as AutoCAD laid it out: dimension and extension lines, arrowheads, text |
| **Notes** | TABLE (schedules, cell text included) · MULTILEADER callouts · LEADER with arrowheads |
| **Other** | POINT · 3DFACE · MESH (face outlines) · viewports on paper-space sheets |

**3D model files:**

| | | |
|---|---|---|
| **GLB / glTF** | `.glb` `.gltf` | Materials and embedded textures; opens instantly, nothing to download |
| **IFC (BIM)** | `.ifc` | IFC2x3 / IFC4 / IFC4x3, element colours and transparency; engine (~2 MB) downloads once |
| **STEP** | `.step` `.stp` | Solids and assemblies, meshed on load; engine (~7 MB) downloads once |

All three open in the same orbitable 3D view — drag to orbit, scroll to zoom, with Iso/Top/Front/Right
presets, Fit, wireframe and a ground grid.

**3D content inside a DWG or DXF** — 3DFACE, MESH, 3D polylines and polyface meshes — gets a **3D**
button on the toolbar when present, showing the model as facets and wireframe beside the 2D sheet.
A drawing that holds no geometry but has a `.model.glb` / `.model.ifc` / `.model.step` beside it (as
Planmind exports them) offers an **Open 3D model** button instead. ACIS solids (`SOLID3D`) inside
DWG/DXF are the one 3D type not yet converted; the toolbar always names what a drawing holds that
cannot be drawn.

Layers keep their colors and linetypes from the original drawing; line weights set directly
on an object are kept too. Layers switched off in a DXF start hidden.

---

## Ask AI about your drawing

Let an AI agent read the drawing you have open, so you can ask "how many doors are on this plan?" or "what size is the largest room?" and get an answer from the drawing itself instead of counting by eye.

Press **Ask AI** on the toolbar to connect an agent.

**What an agent can do**

- Read the drawing: overview (sheets, layers, block counts), text search, and dimensions — counts, sizes and notes
- Count and measure: how many of each block, length and area per layer, and distances or room areas measured from the geometry when no dimension is drawn
- Highlight and zoom in the preview, so you can see what it is talking about
- Take a snapshot of the view (or a region) to look at it

Vietnamese text in the old TCVN3 fonts (`.Vn*`) now displays correctly in the preview and for the agent.

**Setup**

| Agent | How |
|-------|-----|
| Claude Code | Run **DWG: Connect AI Agents…** (or accept the prompt the first time you open a drawing; it only appears when Claude Code is installed). This runs `claude mcp add` for you and registers the server as `dwg-previewer`. |
| GitHub Copilot | Automatic on VS Code 1.101 or newer. The tools appear in Copilot Chat agent mode; the first use in a session may take a moment while the server starts. |
| Cursor, Kiro | Run **DWG: Connect AI Agents…** and pick **Connect Cursor** or **Connect Kiro**. This adds `dwg-previewer` to `~/.cursor/mcp.json` or `~/.kiro/settings/mcp.json`, keeping your other servers; a file with comments is left alone. Kiro picks it up at once; Cursor may need its MCP servers reloaded. |
| Other agents | Run **DWG: Connect AI Agents…** and copy the URL and the `Authorization` header. Add them to the agent's MCP settings; the config format differs per agent, see its MCP documentation. |

**Which files an agent can read.** Drawings in your workspace folders and drawings open in a preview are free. Any other `.dwg` / `.dxf` needs your click on a modal **Allow** prompt first.

**Settings**

| Setting | Description | Default |
|---------|-------------|---------|
| `dwgPreviewer.ai.enabled` | Run the local server that lets AI agents read drawings. It starts the first time you open a drawing, connect an agent or Copilot asks for it. Off: the server stops and nothing new is cached; **DWG: Clear Drawing Cache** removes drawings cached earlier. | `true` |
| `dwgPreviewer.ai.port` | Local port of the server (127.0.0.1 only). If another program uses it, you are told once and AI features stay off until you pick another port. | `45131` |

**Limits.** It works only while VS Code is open — the server lives inside the extension.

**Privacy.** The extension itself sends nothing anywhere. When your agent calls a tool, the drawing text, numbers and snapshots it asks for go to the AI model you chose for that agent, and only then. Agents normally ask before calling a tool. The server listens on 127.0.0.1 and requires a token. Note: Connect passes that token to `claude mcp add` on its command line, so other local processes could see it while that command runs.

---

## Settings

Nothing is required. `dwgPreviewer.converterPath` lets you point at an external converter for
unusual files — almost nobody needs it. The AI settings are listed under *Ask AI about your drawing*.

---

## Found a problem?

Open **View → Output** and select **DWG Previewer** to see exactly what happened during
conversion, then open an issue on the repository with that log and, if you can share it,
the drawing.

---

## More extensions by bumkom

| | Extension | What it does | Highlights |
|---|---|---|---|
| 📐 CAD | **[DXF Previewer](https://marketplace.visualstudio.com/items?itemName=bumkom.dxf-previewer)** | Preview 2D DXF drawings in VS Code | Opens the drawing instead of raw text |
| 📝 Markdown | **[Markdown Viewer Premium](https://marketplace.visualstudio.com/items?itemName=bumkom.markdown-viewer-premium)** | Markdown preview and export to PDF, Word and HTML | Mermaid · PlantUML · Graphviz · KaTeX math · Jira & Backlog markup · Obsidian callouts and wiki links · offline |
| 📝 Markdown | **[Markdown Viewer Lite (Pele)](https://marketplace.visualstudio.com/items?itemName=bumkom.markdown-viewer-lite)** | Fast, lightweight Markdown preview | TOC · in-page search · syntax highlighting · Pele-powered Mermaid diagrams · HTML/PDF export |
| 🤖 AI coding | **[Bumeter — AI Coding Token Usage](https://marketplace.visualstudio.com/items?itemName=bumkom.bumeter)** | See where your Claude Code, Kiro and OpenCode tokens go | Quota and reset times · what consumed the quota · conversations ranked by tokens · skill costs · local only |
| 🤖 AI coding | **[Claude Code Usage](https://marketplace.visualstudio.com/items?itemName=bumkom.bumeter-claude-usage)** | Claude Code quota and context size in the status bar | 5-hour and weekly quota · reset countdown · alerts at 80 % / 90 % · usage analytics · local only |
| 🤖 AI coding | **[Claude Code Skills Manager](https://marketplace.visualstudio.com/items?itemName=bumkom.bumeter-claude-skills)** | Install, enable, disable and remove Claude Code skills | Install from skills.sh, git or a folder · token cost per skill · skills leaderboard · undo and trash recovery |

---

## Support the project

The extension is free and stays free. If it saved you an AutoCAD launch or a license,
**[buy me a coffee ☕](https://buymeacoffee.com/bumkom)** — it keeps the updates coming.

---

*Not affiliated with, endorsed by, or sponsored by Autodesk. AutoCAD, DWG and DXF are
trademarks of Autodesk, Inc., used here only to describe the file formats this extension
reads.*

---

## License

Open source under **GPL-3.0-or-later**. DWG reading is powered by
[GNU LibreDWG](https://www.gnu.org/software/libredwg/) (via `@mlightcad/libredwg-web`, GPL-3.0).
