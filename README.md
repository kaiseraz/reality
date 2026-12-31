# Reality: AI bots that build things and prove them

**Reality is a desktop app in which a team of AI bots, each with its own Linux computer, turns one sentence into a checked result. The bots find the knowledge and fetch the programs a job needs by themselves, and independent code checks what they made before it counts.**

You say "build me a wall bracket that holds 2 kg". The lead asks what is missing, looks up how it is really done, hires specialists, and has you approve a 3D sketch. The specialists choose programs for this very job, prove them on cases with known answers, build their parts and hand them in. A part goes into the sketch only when it is proven. At the end you get a package: build plan, parts list, CAD files and, for a board, its production files.

It is not only for building: the same bots analyse data, research a question, run experiments and write pages.

Reality runs on your own computer; only the model calls, and the web pages and downloads the bots need, go out. The code is Apache 2.0. It began in November 2026 at the Meta Global AI Developer Hackathon ([submission](docs/submission.md)).

- [How a job runs](#how-a-job-runs) · [What it can do](#what-it-can-do) · [Quick start](#quick-start) · [Models and costs](#models-and-costs)
- [Safety and trust](#safety-and-trust) · [Status](#status-what-is-proven-and-what-is-not) · [For developers](#for-developers) · [License](#license-and-credits)

## Three ideas

1. **Nothing is hard-wired.** No list says which program a field has to use. A bot works out what the job needs, compares programs, fetches one and proves it. The engines that ship with Reality are candidates like any other.
2. **Code decides, not the bot.** A bot saying "done" counts for nothing. Contracts, parts, numbers and missions are judged by checks that read Reality's own records.
3. **Only proven parts are built in.** A part that fails goes back to its builder with the reason; the sketch stays as it was.

## How a job runs

1. **Questions.** Everyone starts with one bot, the lead "Reality". It asks what it cannot know, and sums the job up as a brief.
2. **Research.** Before anything is drawn, researchers look into one field each. One of them confirms the numbers in other sources and writes the dossier: reference designs, requirements, key numbers, risks, safety and permits, sources. Code checks that each number cites two sources of different origin or says "single source".
3. **Sketch.** The lead draws the thing as slots, each with a place, a space and a highest mass, and the interfaces that join them. Code checks overlaps, interfaces, masses and limits. You see it in 3D and approve it or say what to change. A team with more than one engineer building one thing is not proposed without one.
4. **Team.** You hire the specialists on one card, with their missions, deliverables, budgets and the access they need. Each works under a contract that code judges.
5. **Programs.** Each specialist chooses its programs and proves them (see [below](#fetching-and-proving-programs)).
6. **Parts.** A finished part is tried in its slot: space, mass, a hole for every screw, contact with what it joins, and every proof on the slot's checklist. A proof counts only if it was run on this very part. Accepted parts replace the drawn ones live, on the lead's screen and on the Lab page.
7. **Package.** When every part is real, the package comes by itself: `buildplan.pdf` (parts list, assembly steps, a drawing of every part), `parts-list.csv`, `model.step`, `parts.zip`, and the production files of a board.

Small requests skip all this: ask something small and the lead just answers.

## What it can do

### Using a computer

Every bot has its own persistent Linux computer with a desktop, a browser, a terminal and a home folder. You watch all of them live, open one large, or take over.

- A bot sees its screen as a picture and as text with exact positions (OCR), and uses mouse and keyboard, up to ten actions in one go. It gets the next picture once the screen is calm.
- **Free clicking** (Costs page, off until you turn it on): a small model on your own computer does the routine clicking after the bot's plan, without using credit. It reads the buttons and fields by name, takes a wrong turn back, and the bot judges the result; where it does not get on, the bot clicks itself. The bot still plans with its own model. One download of 3.4 GB, about 3 GB of memory while it clicks, no graphics card needed. The computer image has to be up to date for programs; web pages work with any.
- Programs open from desktop icons or by name. Provebench, KiCad 9 and FreeCAD are installed; whatever else a job needs, the bot fetches.
- Results open in the real program on the bot's desk: a board in KiCad, a model in FreeCAD or Provebench.

### Finding knowledge

- Bots **search the web**, open pages, read PDFs page by page and **look at pictures**: blueprints, dimension drawings, pinouts. When the free search engine turns programs away, the search goes on with Claude's web search (with an Anthropic key) or an encyclopedia that is open to programs. Checks for humans are never bypassed.
- Each bot keeps a **library** of what it studied in full and cites the passage a rule or number comes from.
- Scientific literature comes from OpenAlex, and your own notes and files from the Knowledge page. Quotes are checked against their source.

### Fetching and proving programs

This is the core of Reality.

- **Choosing.** With `choose_tools` a bot splits the job into needs and compares two to six programs for each, at least one from outside Reality.
- **Fetching onto its own computer** (`equip`) from apt, PyPI, npm, conda-forge or GitHub. Code first checks that the package exists, is not brand new, is widely used and has no known vulnerabilities. Then the bot's own test has to pass.
- **Scientific programs** (`fetch_instrument`) come from Debian into a locked image without network. They have to hit at least three cases with known answers before a run counts. The same script runs once without the program, so an answer the bot simply wrote down proves nothing.
- **Two programs, one answer.** An experiment asks programs that passed its exam and compares them. It counts for a contract or a mission only when two agree and every check passed.
- **Writing the missing tool.** If nothing fits, a bot writes a tool and registers it after a passing run.
- **Tool servers and libraries.** MCP servers and Python libraries are inspected without running them, approved by you and run in a sandbox.

### Building

- **Parts and assemblies:** CAD as code, STEP and STL for any CAD program, production drawings and build plans. Assemblies may have thousands of parts, shown as a tree from the whole product down to a single screw.
- **Strength:** finite elements with FreeCAD, Gmsh and CalculiX. The run uses more than one mesh and refines again when the answer still moves; support reactions must carry the load, and the result is held against textbook formulas where they apply.
- **Circuit boards:** a board may come from any program. `recheck_board` reads the KiCad file, runs KiCad's own design-rule check, compares every pin with the intended circuit and applies the electrical rules from the datasheets. A board without a fault also gets Gerbers, drill file, placement list and a STEP model, so it can go into its housing.
- **Rockets, engines and more:** stability, ascent, tanks, engines, cooling fins, flow, photonics, quantum circuits, molecules and crystals ship as ready engines with independent checks.

### The Lab and Provebench

[Provebench](packages/provebench/README.md) is the lab bench: it measures every labelled number twice, on the exact geometry and on the exported mesh, and shows the result in 3D. You can pull a model apart, cut it open and hide groups. The **Lab page** lists everything your bots built, the team's sketches, and finished examples that open right away.

It is also where experiments run. A question a number can answer becomes a quantity, inputs, variants and known cases. The bench ranks the variants with error ranges and holds them against sources that can be looked up. It says "known", "disagrees" or "candidate", and never "discovery". A validation page is written from the runs the bench has judged.

### Working as a team

- **Experts:** the lead hires for narrow fields and writes each one a profile with methods, a quality bar, typical mistakes and plausibility checks.
- **Handing over:** checked numbers go on a shared team sheet, files into one project folder. When someone gets stuck they are asked to go on, and then the lead is told.
- **Review:** by default an independent reviewer looks at work that passed its code check before it is handed in.
- **Memory:** bots keep a notebook per job, lessons across jobs, and what they know about you and the team. You can read and delete it. Scripts that worked become team skills.
- **Missions:** a goal, criteria and a budget for a team that works through the night. By default it starts its team by itself; the verdict comes from code.

### Everyday work

- **Data analysis:** every number is computed again independently before it shows as verified.
- **Pages** with versions, **routines** on a schedule, **projects** with dependencies and budgets.
- **Visuals:** a diagram or small interactive page beside the chat, marked as drawn, not checked.
- **A real folder:** Reality copies the work into a folder of yours. A file you changed is not overwritten and nothing there is deleted.
- **Your bots:** job title, character, standing instructions and, if you like, a model of their own. **Autonomous** bots get web domains and inspected tool servers without asking; keys and paid services always ask you.
- **Light and dark theme**, a command palette (Ctrl+K), and accounts with an admin.

## Quick start

You need Windows with [Node 24](https://nodejs.org) and [Docker Desktop](https://www.docker.com/products/docker-desktop), plenty of free memory (16 GB is tight with a browser open) and about 40 GB of free disk. There is no installer yet; Reality runs from this folder.

```bash
npm install
cp .env.example .env     # then put in your model key, see below
npm run desktop          # opens Reality in its own window
```

The first start gets what is missing, once: the database, the sandboxes, the Provebench lab bench, the strength calculations and the bots' computers with KiCad and FreeCAD (about 21 GB). That takes a while. If one of the last three cannot be had, Reality starts without it and says so. On first start you create your account; it becomes the administrator. `AUTH=off` in `.env` skips accounts for a single user.

`Start.bat` does the same, shows the progress of the builds and opens Reality in the browser at http://localhost:5173.

**Good to know**

- Keep the laptop plugged in with the lid open during long jobs. On battery, Windows may put it to sleep and the bots stop.
- Keep the folder out of OneDrive, Dropbox or iCloud. A sync client can move `node_modules` to the cloud, and starting then fails with `UNKNOWN: unknown error, read`.
- Fetched scientific programs are downloaded when a bot first needs them.
- An image that is already there is never rebuilt by itself. After changes under `sandbox/` or `packages/provebench`, run `npm run computer:build`, `npm run bench:build` or `npm run fem:build`.

## Models and costs

The bots are set up for **Claude Sonnet 5.6**:

```bash
ANTHROPIC_API_KEY=...
PLANNER=anthropic
# PLANNER_MODEL=claude-sonnet-5-6   (the default)
```

Kimi, DeepSeek and Meta's Muse Spark work through their own keys. With `PLANNER=auto`, the first key found wins, in the order Kimi, DeepSeek, Meta, Claude; so name the provider when several keys are set. A single bot can run on another model. The model should be able to see pictures, or bots cannot read their screens or blueprints. Without a key, only the built-in rules run. `npm run check:model` tests a key in seconds and costs next to nothing.

**What it costs.** Every model call is recorded in dollars. Admins see the total by project, bot, model and account under **More → Costs**, with a CSV of every call. Repeated context is read from Claude's cache at a twentieth of the input price. Played through with scripted bots, a bracket comes to about $0.60 and a Falcon 9 model to about $3 at Sonnet 5.6 prices. For the rocket with a real model we expect $6 to $11; that is an estimate, not a measurement. A chat where everything is allowed has its own dollar limit. There is no monthly spending limit in Reality yet, so set one with your provider.

Other settings, all explained in [.env.example](.env.example) or [config.ts](apps/server/src/config.ts): `REVIEW_ROUNDS` (0 switches reviews off), `LOCAL_HAND` (`off` hides the free clicking below), `DESKTOP_HELPER` (lets Claude Haiku do routine clicking after a bot's plan; off by default), `LAB_BUYING` (lets a model search for programs from the Lab page; off by default), `LAB_DISK_GB` (space for fetched programs) and `PROJECT_FOLDERS`.

## Safety and trust

- **You decide.** Hiring a team, approving a sketch, new web domains, tool servers and libraries are cards you answer. Autonomous bots get domains and inspected tool servers without asking, and a fully automatic mission also starts its team by itself.
- **Or allow everything.** The switch at the message box turns the asking off for one chat, up to a limit in dollars you set. The lead asks at the start what you want; after that sites, programs, the team and a sketch whose checks pass are approved at once. At the limit the bots stop (a call already under way is still finished), and you can raise it. Passwords, keys and payments stay with you, and programs with known security problems are not installed.
- **Bot computers** sit on a network without internet. A gateway lets each one reach only its allowed domains and logs every decision. Your own folders are never mounted. Inside its computer a bot has `sudo`, and the browser needs relaxed seccomp rules; the isolation rests on the network, the missing mounts and resource limits.
- **Analysis and lab code** runs in containers without network, read-only and not as root.
- **Keys** stay in the server and never enter a sandbox. Keys for tool servers are stored encrypted, and bots never see them.
- **Real-world safety:** the dossier names hazards, permits and when to stop. Reality checks calculations and files, not the finished object. Have a qualified person check anything that can hurt someone.

## Status: what is proven and what is not

As of 28 December 2026.

**Tested with real programs and scripted bots** (what the bots say is written down, everything they do is real):

- Whole jobs from question to package: a bracket, a drone, a Falcon 9 model with 21 parts and a data job. The first three also with API faults and careless tool input.
- One bot that proves R and ngspice, compares them, and builds a small board.
- Operating the desktop with mouse and keyboard: 21 of 21 checks right.

**Tested with live models:** bot teams with completed contracts on Muse Spark, which also operated KiCad, and about 170 evaluation jobs on Claude Haiku 5.5. An [evaluation of instruments](docs/eval/instruments-report.md) reached its goals in 9 of 9 runs. The [data evaluation](docs/eval/report.md) got 14 of 14 tasks right with the rule-based planner, not a model.

**Not proven yet**

- Any full job with Claude Sonnet 5.6, and so how well a real model chooses, fetches and proves programs in the new flow.
- Claude's web search as the fallback, and reading PDFs from real websites, in a live run.
- Kimi and DeepSeek against their real endpoints.

**Known gaps**

- No installer, no payment and no monthly limit per user. No SSO and no password mail.
- The first start on a new machine has been checked in parts, not yet from start to end on an empty computer.
- OCR can misread small labels. Without a graphics card, 3D on the bots' desktops is slow to appear.
- Boards show simplified bodies for parts without a 3D model. Chips without known rules are named as not judged.

## For developers

```
apps/desktop         The desktop app (Electron): starts everything and shows the window
apps/server          The trusted core: API, chat engine, teams and contracts, sketches, lab,
                     bot computers, sandboxes, checks, costs
apps/server/eval     Evaluations and scripted whole jobs
apps/web             The interface (React, three.js)
packages/provebench  The lab bench: measuring, checks, drawings, build plans, 3D viewer
packages/schemas     Contracts shared by server and web (Zod)
packages/workspace   Workspace components and templates
sandbox/             Images: bot computer, analysis, bench, finite elements
samples/             Example data and the Lab page's examples
deploy/              Running Reality on a server
docs/                Plan, decisions (adr/) and evaluation reports
```

```bash
npm run check          # types, lint, format and tests (needs Docker and Postgres)
npm run check:model    # does the configured model work with Reality? (small model calls)
npm run dev            # API on :8787, interface on :5173
npm run reset-password -- you@example.com
```

Some tests are off by default: `RUN_NETWORK_TESTS=1`, `RUN_COMPUTER_TESTS=1`, `RUN_KICAD_TESTS=1`, `RUN_DFT_TESTS=1`.

A whole team job without a model, from `apps/server`, with `TEST_DATABASE_URL` naming a database of its own:

```bash
npx tsx eval/staged-team.ts bracket   # or drone, falcon, data; --serve keeps the room open
npx tsx eval/staged-rocket.ts         # one bot, two fetched programs, a small board
```

`LOOSE=1` makes the bots careless and `FLAKY=1` plays a bad day of the API. The other `eval:*` scripts in [package.json](package.json) mostly make real model calls and cost money.

The server's routes live next to their features in `apps/server/src`. Background: [execution plan](docs/execution-plan.md), [decisions](docs/adr/), [deployment](deploy/README.md). The older documents describe the state at their time.

## License and credits

Reality's own code is Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE). Programs that bots fetch keep their own licenses.

It stands on open source and public data. What it uses and under which licenses:

| Component                                                                                                                                                                                                | Used for                                                              | License                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [AIO Sandbox](https://github.com/agent-infra/sandbox) — `ghcr.io/agent-infra/sandbox`                                                                                                                    | the base image for a bot's own computer                               | Apache-2.0                                                                                |
| [Blobatar](https://blobatar.dev/) — `@blobatar/react`                                                                                                                                                    | the bots' animated figures                                            | MIT                                                                                       |
| [LangGraph.js](https://github.com/langchain-ai/langgraphjs) (`@langchain/langgraph`)                                                                                                                     | the orchestrator's graphs, checkpoints and interrupts                 | MIT                                                                                       |
| [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)                                                                                                          | tool protocol for acquired capability servers                         | MIT                                                                                       |
| Fastify, Zod, React, Vite, three.js, dockview, xterm                                                                                                                                                     | server framework, contracts, UI and its parts                         | MIT (each component's own)                                                                |
| [statsmodels](https://www.statsmodels.org/), [RDKit](https://www.rdkit.org/), [DuckDB](https://duckdb.org/), [OpenCascade](https://github.com/Open-Cascade-SAS/OCCT) via `cadquery-ocp`                  | capabilities a bot can acquire for statistics, molecules, SQL and CAD | BSD-3 (statsmodels, RDKit), MIT (DuckDB), LGPL-2.1 with the Open CASCADE exception (OCCT) |
| [KiCad](https://www.kicad.org/), [FreeCAD](https://www.freecad.org/), [Gmsh](https://gmsh.info/), [CalculiX](https://www.calculix.de/)                                                                   | in the images for the bot computers, boards and strength calculations | GPL-3.0-or-later (KiCad), LGPL-2.1-or-later (FreeCAD), GPL-2.0-or-later (Gmsh, CalculiX)  |
| [build123d](https://github.com/gumyr/build123d), [CadQuery](https://github.com/CadQuery/cadquery)                                                                                                        | CAD as code, on the bench and the bot computers                       | Apache-2.0                                                                                |
| [OpenAlex](https://openalex.org/)                                                                                                                                                                        | the public API behind research steps                                  | public API                                                                                |
| [NOAA GML Mauna Loa CO₂ monthly means](https://gml.noaa.gov/ccgg/trends/data.html) (Dr. Xin Lan, NOAA/GML, and Dr. Ralph Keeling, Scripps Institution of Oceanography)                                   | real public data in `samples/real/co2_mm_mlo.csv`                     | public domain (U.S. Government work; NOAA asks for citation)                              |
| [UCI Bike Sharing Dataset](https://doi.org/10.24432/C5W894), Fanaee-T, H. & Gama, J. (2013), _Event labeling combining ensemble detectors and background knowledge_, Progress in Artificial Intelligence | real public data in `samples/real/bike_day.csv`                       | CC BY 4.0                                                                                 |
