# Reality: the AI workspace that morphs to the task

**Reality is an open-source AI workspace that turns one sentence into a checked result: a team of AI bots, each with its own Linux computer, builds the work, and independent code verifies every number before it is shown.**

**Built during the Meta Global AI Developer Hackathon (November 2026) on Meta's Muse Spark.** Licensed under Apache 2.0.

You bring only the task. Reality brings the rest: it **acquires the capabilities** the task needs at runtime (a statistics library, a SQL engine, a chemistry toolkit, a CAD kernel), **shapes its workspace** around the work (data, lab, 3D CAD, a bot's live computer), and puts a **team of bots** on it, each with its own Linux computer. What makes it different: **every result is checked by code, independently**. No bot, not even the lead, can declare its own work done.

Built for the Meta Global AI Developer Hackathon, on Meta's Muse Spark.

- Submission text: [docs/submission.md](docs/submission.md)
- Plan and architecture: [docs/execution-plan.md](docs/execution-plan.md) · Decisions: [docs/adr/](docs/adr/)
- Evaluation: [docs/eval/report.md](docs/eval/report.md)

## What it does

**One lead, a team it hires.** Everyone starts with one bot, the lead "Reality". Ask it something small and it answers. Give it a real job and it proposes a team on a card: specialists with a mission, a deliverable, a budget, the web domains and setup their computers need, and how code will check the job. You hire the team once. Each specialist then works under a **contract**: it hands in its work, and code decides whether it is met (a command on its computer exits 0, a file exists with the right content, a Reality task passes verification, or you accept it). Late or unproven work fails. Released bots rest with their **record** of met and failed contracts, and the lead hires proven ones again. Bots save scripts that worked as **team skills** for others to reuse.

**Experts, not helpers.** The lead hires each specialist for a field as narrow as a job title ("PCB power-delivery engineer", not "engineer") and writes its **expert profile**: the methods and standards of that field by name, the quality bar a senior reviewer applies, the typical mistakes, plausibility checks with real numbers, and the programs professionals use. The specialist is briefed as a senior of that field (the PCB and CAD rules go only to engineers), and a reviewer from the same field can be hired to find the faults first. Before a specialist hands in its work, it **reviews it itself** against its quality bar; without that review nothing is handed in, and the review shows on its contract card. What a bot learns stays with it: how each of its jobs ended (written by code) and the **lessons** it records go with it into every later job, in any chat, so a rehired expert starts where it left off. `npm run eval:experts` compares specialists with and without a profile, judged blind.

**Bots equip themselves, without a list.** There is no catalog of tools a field may use: that would set the limit. A new bot's first job is to equip itself as a senior of its field would. It works out what the job needs as capabilities, finds what professionals use, and fetches it from wherever it is published (apt, PyPI, npm, conda-forge, GitHub) with `equip`. Code checks every package first, the same way for `equip` as for a plain `pip install` or `npm install` on the bot's computer: it must exist, be at least 90 days old, be widely used (a look-alike of a known name is used by few) and have no known vulnerabilities in exactly that version. It installs exactly the checked version and runs the bot's own test, a small real task of its field with a known answer. Only a passed test makes something equipment. Where nothing does the job, the bot writes the tool itself and registers it with `register_tool`: after one passing run it calls it directly, with its own argument schema. The tools of installed MCP servers become its own tools too, called directly rather than through a generic call. What it has, what failed and why, and what waits for you show on its page.

**They know their field from its sources.** A model knows a field the way someone who once read about it does: roughly, and sometimes wrong in the detail that decides the result. Each expert builds its own **library**: the standard, the handbook chapter, the key papers, the manuals of its programs, worked examples, each read in full (`study`) and searched by passage (`consult`), cited as `[L3.12]` where a rule or a number is used. The library stays with the bot from job to job. And it **proves what it can do**: it takes worked examples from those sources, reproduces them with its own tools, and code compares the result with the answer the source states (`prove_skill`). The expected value must really stand in the source, so a match proves something; a miss shows a method to fix before real work depends on it. Sources and proven skills show on the bot's page.

**They plan, keep a notebook, and are reviewed by someone else.** Under a contract a specialist writes its plan before it builds: the milestones, and how each is checked. Every turn starts from a fresh conversation, so Reality keeps a **notebook** per job: what the bot's tools returned, and its own plan, decisions, findings and open points; the next turn starts from there instead of starting over. Before work is handed in, an **independent senior of the same field** reviews it in a fresh conversation, with the job and the quality bar but none of the specialist's reasoning. It does not take the summary's word: it opens the files, reruns the numbers on the specialist's computer and looks rules up in its library. Faults go back to be fixed before code checks the contract; they show under Checks, and what a reviewer had to catch stays with the specialist as a lesson.

**A bot that is yours.** Each bot has a **job title** in your own words ("Head of research") beside the role that sets its tools, a **character** of its own (the lead gives every specialist it hires a different one), and **standing instructions** you write once and it follows in every chat. You can put a single bot on a **model of its own**: the bot page offers every model a configured key can answer (Kimi, Claude, Meta), and everyone else stays on the common one. What the team learns stays on **three levels that go into every chat**: what it knows about you (how you like things, what you decided), what the team knows about the work, and each bot's own notes. Bots write there with `remember`; you read all of it on the team page and the bot's page and take back whatever should not be kept.

**What it costs is kept down by design.** A bot's turn sends the same instructions and tool list on every step, up to thirty times. Reality puts everything that stays the same first and what changes (the notebook, a mission's budget) last, so the provider's prompt cache serves the repeated start at about a tenth of the price; cached tokens are counted at their own price (`MODEL_PRICE_CACHED`). A review costs model calls, so only work that already passes its code check is reviewed, once by default (`REVIEW_ROUNDS`, 0 switches it off). Equipping, the library and the proofs are paid once per expert, not per job: a rehired expert brings them along.

**What a bot may fetch by itself.** Everything that runs only on its own computer and passes the checks, it fetches without asking. What reaches beyond it (a new domain, a tool server) waits for you: after onboarding on **one card** with a reason for each item, which you tick one by one, and later as a single card. A tool server you ticked installs without a second card, unless its inspection finds something to judge or it needs a key. Switch a bot to **autonomous** on its page and it gets domains and tool servers by itself as well; keys, paid services, hosted servers that would receive data and anything that failed a check always ask you.

**Every bot has its own computer.** A persistent Linux machine per bot (the open-source [AIO Sandbox](https://github.com/agent-infra/sandbox), Apache 2.0) with a browser, a terminal and a home folder that survives restarts. Bots run commands, write files and browse; you watch all computers live as tiles on the right and click one to watch it large or take control. The computers sit on a Docker network **without internet**; Reality's gateway lets each one reach only the domains you allowed, only public addresses on ports 80/443, and logs every decision. A domain a bot asks for turns into an Allow/Deny card, unless you set that bot to autonomous.

**A real folder on your computer.** The bots in a chat share one project folder inside the sandbox, and Reality copies what they make to a folder of yours (by default under Reality in your documents; choose another in the Files tab). No bot computer ever has your folder mounted. A file you changed is not overwritten, the new version lands beside it, and nothing there is deleted. On a server, set `PROJECT_FOLDERS=off`.

**A desk to start from.** A bot's computer starts on a desktop, not in a browser: its name on the wallpaper and icons for the browser, Provebench, FreeCAD and KiCad, each opened with a double click. The bot goes from the web to its bench and back like someone at their own computer. A finished bench opens on that desk, in Provebench or as STEP in FreeCAD (fitted, isometric), and clicking a bench in the computers view opens it on its bot's screen when that computer is on.

**Provebench, the lab bench.** Bots model parts with build123d and write the numbers that matter onto the model; [Provebench](packages/provebench/README.md) measures each one on the exact geometry and again on the exported mesh by an independent method. A label is green only when both agree with the bot's claim. The bench opens in 3D in Reality and on the bot's desk, with the parts list, the checks and STEP for any CAD program.

**More than a computer.** When a picture says it better than words, a bot draws it with `show_visual`: a diagram, a plan or a small interactive page opens beside the chat and updates in versions. It runs in a closed frame without access to Reality's data or the network, and is marked as drawn, not checked.

**It acquires what it lacks.** When a task needs something the sandbox does not have, Reality finds a candidate (a PyPI wheel, or an MCP server from PyPI, npm or the MCP registry), inspects it without running it (files, licence, OSV advisories), asks you once, installs it into an isolated layer, runs a requirement test, then uses and reuses it. Shown live: statsmodels (seasonality), DuckDB via MCP (SQL), RDKit (molecules), OpenCascade (CAD).

**Lab and engineering.** Simulations for thin films, ring resonators, tolerance stacks, quantum circuits, molecules and crystals, each re-checked by an independent method. Ask for a jet engine and Reality acquires a CAD kernel and builds a **turbofan of about 2,000 named solids**, exports **STEP** for any CAD program and shows it in 3D: orbit, cut it open, hide groups, search the parts list. An independent check recounts the parts and recomputes volumes from the meshes. No Fusion, no Python on your machine.

**Design you can watch.** The lab also designs **circuit boards** (placement, a two-layer router with vias and 45° tracks, KiCad 8 board files, Gerber and drill files, part models) **rockets** (from an orbital launcher to a club rocket on a shop-bought solid motor, with Barrowman stability, the flight off the launch rail and the descent under its parachutes) and **assemblies by hierarchy**, each re-checked by an independent method (the board by recomputing clearances and connectivity from the file itself). A bot's result then **opens in the real program on its own desktop**: a board in KiCad first as placed with the ratsnest, then routed, then in KiCad's 3D viewer with the part models; a jet engine in FreeCAD, about 1,900 parts built one at a time in under a minute, coloured by group, shell last and see-through. The web view shows the same boards in physically based 3D, with a build you can replay.

**Bots that operate the programs themselves.** A bot looks at its screen (a picture, plus the text on it read with OCR and its exact position) and uses mouse and keyboard, one action or a short list of them per turn. A step takes well under a second besides the model: one call to a Python session on its computer does the actions, waits until the screen is calm and reads text again only where the screen changed (it used to take 8.4 s); programs on the desk open by name. Muse Spark has opened KiCad's Inspect menu, run the Design Rules Checker, read the result, closed it and saved the board with its own keystrokes. Someone who changes a board by hand (the bot, or you after taking over its desktop) asks for `recheck_board`: the file as KiCad saved it goes through the same independent check, including whether any pad moved to another net.

**Data analysis with proof.** Reality plans, you approve, it runs in a locked-down sandbox, and every number is re-computed independently before it is shown as verified. Numbers a bot writes that no tool produced are flagged in the chat. Evaluation: 14 tasks (6 synthetic with known truth, 8 on NOAA Mauna Loa CO₂ and UCI Bike Sharing): **14/14 correct, 0 policy violations**; a fixed-tool baseline gets 7/14.

**Instruments: the programs professionals compute with, calibrated before they count.** When a job needs a real scientific program, a bot fetches it from Debian (only Debian main, every version pinned, built into a locked image without network) and **calibrates** it on at least three cases with a known answer: a formula, an exact value or a published one. Each case also runs without the program, so an answer the bot computed by itself calibrates nothing, and a reference may not hold a number the program printed before. Only then does a run count, and only with a check the bot wrote that Reality **proves** first: it must pass the real result, reject an empty one and one with any single number moved, and not copy the result's numbers. Seven fields work this way, each with its own test: circuits (ngspice, on textbook filters), quantum chemistry (psi4, on exact and textbook energies), molecular dynamics (LAMMPS, on the Lennard-Jones law), materials (GPAW, on published PBE lattice constants), statistics (R, on NIST's certified regressions), water and steam (iapws, on the NIST WebBook) and astronomy (ERFA, on the IAU definitions of time and Earth rotation). Unused images are removed; a dropped image is rebuilt from its pinned versions and calibrated again before it runs. Decision: [ADR 0014](docs/adr/0014-instruments.md).

**Missions overnight.** Give a team a goal, criteria and a budget; it works until done. The verdict comes from code over fully verified evidence, with a report page.

**And:** research with citations checked against the source (OpenAlex, your notes), versioned pages, routines on a schedule, projects with dependencies and budgets, accounts.

**The interface.** A dark, calm workspace: the sidebar folds with Ctrl+B, the chat in the middle, the bots' computers on the right. Each bot is a [blobatar](https://blobatar.dev/) made from its name, so the same name is the same creature everywhere, and its face shows what it is doing (thinking, searching, working, waiting for you, done). Every bot wears the interface's black and white; they differ by silhouette (ten of them, spread evenly over names) and eyes; a bot that joins a chat splits off it at the top of that chat, the way the drop in the logo has split off its shape.

## The model: Kimi K3 by default

Reality's bots are set up for Moonshot's Kimi K3, through its Anthropic-compatible endpoint (`https://api.moonshot.ai/anthropic`). It drives the **bots' conversations and tool use**, the **independent reviewer**, the **planner** (structured output via a forced tool call) and **research answers**. Set `KIMI_API_KEY` (and `KIMI_MODEL` if yours is not `kimi-k3.1-pro`; `kimi-k3` is the other current id). `PLANNER=auto` picks Kimi whenever its key is set, then DeepSeek (`DEEPSEEK_API_KEY`), then Meta's Muse Spark (`META_MODEL_API_KEY`, what Reality was first built and tested on), then Claude (`ANTHROPIC_API_KEY`), then built-in rules. Without any key, Reality still runs fully with deterministic planners. The live runs so far were on Muse Spark; Kimi K3 is not yet tested against its real endpoint (see Status).

Check a key in seconds:

```bash
npm run check:model
```

It verifies that the model answers, calls a tool and uses its result, gives structured output, and accepts all of Reality's bot tools, and says what to fix when a step fails. The bot model tolerates small endpoint differences (string tool arguments, odd stop reasons) and retries passing failures.

## Trust model

- **Verification by code.** Results, contracts and missions are judged by independent checks; a bot's own claim counts for nothing.
- **Sandboxes.** Analysis code runs in containers without network, read-only, non-root. Capabilities are mounted read-only after inspection and your approval.
- **Bot computers.** Isolated network, allowlisted egress through a gateway, no host mounts, resource limits, idle shutdown, a full log. Their screens reach your browser only through Reality, so the computer's key never does.
- **You decide.** Installations, plans with custom code, hiring a team and web access are approvals; a deterministic policy auto-approves only fully machine-checked plans that use reviewed analyses.
- **Tool servers.** Every server a bot gets runs in a sandbox with no network, unless you approved domains for it; then the gateway is its only way out and every other host is refused and named. A hosted server is reached over https only, and its card says who receives what a bot sends.
- **Skills from GitHub, when you ask.** Written methods a bot can get, pinned to a commit, read as text, checked for licence and hidden instructions, and usable once you approved what they say. They bring no rights: their scripts run only on the bot's own computer.
- **Secrets.** Reality's own keys stay in the server and never enter sandboxes or computers. A key you type on a tool server's approval card is stored encrypted, goes only to that server, works only for your bots, and is cut out of whatever comes back. No API returns it and bots never see it.

## Quick start

On Windows, double-click `Start.bat`: it checks Node and Docker, starts Docker Desktop if needed, installs and builds what is missing on the first run (the bot computers are a one-time download of about 9 GB), starts Reality and opens http://localhost:5173.

Or by hand:

```bash
npm install
npm run setup   # Postgres + sandbox images (Docker must be running)
npm run dev     # API on :8787, UI on http://localhost:5173
```

Keep the checkout out of a synced folder (OneDrive, Dropbox, iCloud). A sync client that frees up space leaves the files in `node_modules` in the cloud only, and `npm run dev` then fails with `UNKNOWN: unknown error, read` as soon as the sync client is not running. A folder such as `C:\dev\reality` avoids it.

As a desktop app instead of a browser tab: `npm run desktop` opens Reality in its own
window, starts the server if it is not running, and asks for a chat's project folder
in the system's own file explorer, with real paths.

Copy `.env.example` to `.env` and set `KIMI_API_KEY` (and optionally `KIMI_MODEL`). The bots' computers need their image once (about 9 GB):

```bash
docker pull ghcr.io/agent-infra/sandbox:1.11.0
```

Results open in KiCad 8 and FreeCAD 0.21 on the bot desktops. `Start.bat` builds that image once by itself (about 2.5 GB on top), since `.env.example` sets `COMPUTER_IMAGE=reality-computer:dev`; by hand it is:

```bash
docker build -t reality-computer:dev sandbox/computer
```

`npm run eval:desktop` and `npm run eval:desktop-cad` run a board and a turbofan through a real bot desktop and take pictures of the screen. `npm run eval:desktop-drive` has the configured model operate KiCad itself (real model calls, a little credit).

Instruments need no setup: the first time a bot fetches one, Reality builds its image on `debian:bookworm-slim` (`INSTRUMENT_BASE` names another base image), which needs Docker to reach the Debian archive once; runs and calibrations then have no network. Whenever a bot fetches an instrument, images nobody used for 30 days are removed; one is rebuilt from its pinned versions when it is needed again.

On the Lab page a person can ask any question a number can answer. It becomes an experiment of its own: the quantity, its inputs, the variants, and at least three known cases. Known answers are worked out by the bench from the published formula, or have to stand word for word on the page they are quoted from; the person looks the experiment over and runs it. A bot does the same with `plan_experiment`. From the Lab page this takes a model and is off with `LAB_BUYING`; it has been run end to end with written-out plans and real programs, not yet with a live model.

**A bot picks its own programs for each job.** Nothing is laid down in advance: with `choose_tools` it says what the job needs, compares two to six programs per need (at least one from outside Reality), takes one and gives its reason; the engines that ship with Reality are only candidates among them, and one it did not choose does not run. A chosen program counts once it is proven, and that is read from the records, never from the bot's word: an instrument after its known cases, a program on the bot's computer after its test. A specialist under contract cannot hand in work before that. A board may come out of any program: `recheck_board` takes the KiCad file and the circuit it is meant to be, and KiCad judges it afresh, pin by pin. `apps/server/eval/staged-rocket.ts` plays a whole job (flight in R and ngspice, 34 parts in CadQuery, a board in KiCad) with real programs and a bot whose words are written down: it shows that the way works, not how well a live model walks it.

Bots do the whole of it from a chat: `plan_experiment` makes the experiment, `fetch_instrument` and `offer_instrument` bring programs chosen for that very question, `run_experiment` runs it. The answer is a card in the chat. It counts for a mission's criteria and a specialist's contract only when two programs agree and every check passed, and the value is the bench's own, never the bot's.

The experiments that ship are examples. The bench gets every number the same way (bending beams, buckling columns, plates with holes, ringing bars, cooling fins, metal crystals). No recipe names a program: a run says which quantity it needs, computed by two programs if they can be had, and sets the exam, at least three cases with known answers. Of those that pass, the one closest on the exam answers and the others second it. Whoever brings a program (the shelf of ones used before, a bot with `offer_instrument`, or, with `LAB_BUYING=on`, a model that searches Debian and writes the script) is heard only after passing it, and a program fitted to the quantity it is asked about counts for nothing. `LAB_BUYING` is off by default because it costs model calls and downloads; the search by a model has been tested with recorded answers only, not yet with a live model. `LAB_DISK_GB` (20) caps the disk fetched programs take together.

On first visit, create your account (the first one is the administrator). For a single-user setup without login, set `AUTH=off`.

## Layout

```
apps/server        Trusted core: API, orchestrator (LangGraph), planners, sandbox runner, capability
                   engine, verifier, lab and CAD, chat engine, team and contracts, bot computers
apps/server/eval   Evaluation suite, Meta probe, lab and CAD smoke tests
apps/web           React SPA: chat, workbench, figures (three.js), lab and CAD views, studio
packages/schemas   Zod contracts shared by server and web
packages/workspace Component registry, patch engine, templates
samples/           Datasets with known ground truth; samples/real: real public data;
                   samples/lab: the lab page examples (packed by samples/pack-lab.mjs)
sandbox/python     Base image for untrusted analysis code
docs/              Execution plan, ADRs, evaluation report, submission
```

## Commands

```bash
npm run check          # typecheck + lint + format check + tests (needs Docker + Postgres)
npm run check:model    # is the configured model (Kimi, DeepSeek, Muse Spark or Claude) ready for Reality?
npm run eval           # evaluation suite → docs/eval/report.md (needs network)
npm run eval:experts   # experts vs. generic specialists, judged blind → docs/eval/experts-report.md (needs a model key)
npm run dev:server     # http://127.0.0.1:8787/api/health
npm run dev:web        # http://localhost:5173
npm run desktop        # Reality as a desktop app (Electron), with the system's folder explorer
npm run sandbox:build  # sandbox image only
```

Opt-in tests: `RUN_NETWORK_TESTS=1` (real capability acquisition, CAD kernel), `RUN_COMPUTER_TESTS=1` (a real bot computer behind the gateway). Tests use their own databases; your data is untouched.

## API (selection)

| Method           | Path                                                                                                 | Purpose                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| POST / GET       | `/api/tasks`, `/api/tasks/:id`, `/api/tasks/:id/approval`                                            | Tasks, their state and approval gates                      |
| GET              | `/api/tasks/:id/events`                                                                              | Live events (SSE)                                          |
| GET              | `/api/capabilities`                                                                                  | Capability registry with lifecycle and tests               |
| GET / POST       | `/api/bots`, `/api/bots/:id/chat`                                                                    | Bots (the lead is created on first use) and their chat     |
| GET / POST       | `/api/chats`, `/api/chats/:id/messages`, `/api/chats/:id/answers/:mid`                               | Chats; answers to questions, access, team and review cards |
| GET / POST       | `/api/missions`, `/api/missions/:id/stop`                                                            | Missions with goal, criteria, budget and verdict           |
| GET / POST       | `/api/bots/:id/computer`, `/start`, `/stop`, `/access`                                               | A bot's computer: status, files, log, allowed domains      |
| GET              | `/api/computers`, `/api/bots/:id/computer/thumb`                                                     | Which computers are on; a screen picture for the overview  |
| GET              | `/api/bots/:id/computer/screen/*`                                                                    | The live screen (noVNC and its WebSocket, proxied)         |
| POST             | `/api/tasks/:id/bench/desk`                                                                          | Open a finished bench on its bot's desk                    |
| GET              | `/api/files/:id`                                                                                     | Binary results (STEP, STL)                                 |
| GET / POST / PUT | `/api/pages`, `/api/routines`, `/api/projects`, `/api/knowledge`                                     | Pages, routines, projects, knowledge                       |
| GET / POST       | `/api/auth/me`, `/api/auth/setup`, `/login`, `/logout`, `/users`, `/password`, `/users/:id/password` | Accounts (when `AUTH=on`): sign-in, members, passwords     |

## Status and known gaps

- Live models: on Muse Spark `npm run check:model` passes 4/4 against the real endpoint, and bot teams have planned, hired specialists and completed code-checked contracts on it. Kimi K3, the default, and DeepSeek are wired the same way and covered by tests, but not yet run live. The 14/14 evaluation was measured with the rule-based planner; a run of that set with a model is still to come.
- Results on the bot desktop are tested on a real computer: board in KiCad (placed, routed, 3D), turbofan in FreeCAD (part by part, under a minute for ~1,900 parts), and Muse Spark operating KiCad (DRC from the menu, save, re-check). On a desktop without a graphics card several parts can land in one repaint late in the build. Screen text comes from OCR: small or unusual labels can be misread, then the bot aims by the picture, which is less exact. The re-check after a hand edit does not judge copper zones and arcs: it says so and the board does not pass. Custom footprints get a generic body with pins, not the real shape of the part.
- Provebench on the bot desk draws 3D without a graphics card: the bench shows after about half a minute, the first time after a new computer image after about a minute (the window says it is opening meanwhile).
- Bot computers relax seccomp for the browser (as the AIO Sandbox documents) and give the bot `sudo` inside; isolation rests on the network, no host mounts and limits.
- Instruments with bot teams: one evaluation of three missions (a subwoofer filter, the water molecule, solid argon) times three ways of staffing reached all goals in 9 of 9 runs; a second run to confirm it is still to come, as is a first run of the germanium mission (`npm run eval:deep` in `apps/server`; it needs a model API key). Report: [docs/eval/instruments-report.md](docs/eval/instruments-report.md). The GPAW test is opt-in (`RUN_DFT_TESTS=1`: a 1.2 GB image and about five minutes).
- Passwords: each account changes its own in the account menu (with the current one); an admin gives someone who forgot theirs a new one on the Accounts page (a random password, shown once; or through the API, `POST /api/auth/users/:id/password`); a locked-out admin runs `npm run reset-password -- you@example.com` on the server, which prints a random password once. Every change ends the account's other sessions. Reality sends no mail, so there is no reset link.
- Not yet: gVisor in a real run, SSO.

## License and credits

Reality's own code is Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE).

It stands on open source and public data. What it uses and under which licenses:

| Component                                                                                                                                                                                                | Used for                                                              | License                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [AIO Sandbox](https://github.com/agent-infra/sandbox) — `ghcr.io/agent-infra/sandbox`                                                                                                                    | the base image for a bot's own computer                               | Apache-2.0                                                                                |
| [Blobatar](https://blobatar.dev/) — `@blobatar/react`                                                                                                                                                    | the bots' animated figures                                            | MIT                                                                                       |
| [LangGraph.js](https://github.com/langchain-ai/langgraphjs) (`@langchain/langgraph`)                                                                                                                     | the orchestrator's graphs, checkpoints and interrupts                 | MIT                                                                                       |
| [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)                                                                                                          | tool protocol for acquired capability servers                         | MIT                                                                                       |
| Fastify, Zod, React, Vite, three.js, dockview, xterm                                                                                                                                                     | server framework, contracts, UI and its parts                         | MIT (each component's own)                                                                |
| [statsmodels](https://www.statsmodels.org/), [RDKit](https://www.rdkit.org/), [DuckDB](https://duckdb.org/), [OpenCascade](https://github.com/Open-Cascade-SAS/OCCT) via `cadquery-ocp`                  | capabilities a bot can acquire for statistics, molecules, SQL and CAD | BSD-3 (statsmodels, RDKit), MIT (DuckDB), LGPL-2.1 with the Open CASCADE exception (OCCT) |
| [OpenAlex](https://openalex.org/)                                                                                                                                                                        | the public API behind research steps                                  | public API                                                                                |
| [NOAA GML Mauna Loa CO₂ monthly means](https://gml.noaa.gov/ccgg/trends/data.html) (Dr. Xin Lan, NOAA/GML, and Dr. Ralph Keeling, Scripps Institution of Oceanography)                                   | real public data in `samples/real/co2_mm_mlo.csv`                     | public domain (U.S. Government work; NOAA asks for citation)                              |
| [UCI Bike Sharing Dataset](https://doi.org/10.24432/C5W894), Fanaee-T, H. & Gama, J. (2013), _Event labeling combining ensemble detectors and background knowledge_, Progress in Artificial Intelligence | real public data in `samples/real/bike_day.csv`                       | CC BY 4.0                                                                                 |

> This folder is inside OneDrive. If syncing `node_modules` causes slowness or file locks, move the repo outside OneDrive or exclude `node_modules` from sync.
