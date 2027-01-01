# 25 — 5D bug hunt and UI/UX cleanup: the prompt for chats A and B

You are one of two independent chats, **A** or **B**. Your first message says which. Follow this file step by step. It covers the whole budget (BC3 / 5D) part of VisorGuBIMGal: five rounds of bug hunting, then one round of UI/UX. The pull request comes after all of it and is not part of this job.

**Goal:** find and fix what makes a budget wrong, loses data, sends out something private or stops the user, and only then make the interface cleaner.

---

## 1. Who does what

| | Chat A | Chat B |
|---|---|---|
| Folder | `VisorGuBIMGal-5d` | `VisorGuBIMGal` |
| Branch | `feat/bc3-5d` | `gemini/bc3-5d` |
| Hunts in | what B's side built | what A's side built |
| Fixes | the files A owns | the files B owns |
| Also | merges both branches at the end of each round | checks the merged result |
| Browser tests | `E2E_PORT=5181` | `E2E_PORT=5191` |
| New Chrome debug ports | 9910–9940 | 9950–9980 |
| New unit tests | from `t278` | from `t314` |
| Bug numbers | `R1-A01`, `R1-A02`… | `R1-B01`, `R1-B02`… |

**File owners.** The table «Propiedad de archivos» in `docs/24_5d_pendiente.md` decides, with A in place of Claude and B in place of Gemini. For a file that is not there, `git log --follow` shows which task created it, and «Reparto» in the same document shows whose task that was. In short:

- **A owns:** the core (amounts, editing, reading and writing BC3), the store, session and window bridge, certifications, costs, margins, orders, contracts, purchases, invoices, results, cash flow, accounting and price revision.
- **B owns:** reports (PDF and Excel), spreadsheets, price banks, rules, comparisons, offers, attachments, parametric prices, measuring on plans, specifications, waste, carbon, quality, safety, maintenance and the assistant.

If a fix needs a file of the other chat, write the exact change in your report and let the owner make it.

## 2. Rules that never change

1. **Never write in the other chat's folder.** Reading it is fine. Leave the other worktrees (`VisorGuBIMGal-gemini`, `VisorGuBIMGal-kernel`) alone.
2. **Local commits only.** No push, pull request, release or tag. Never rewrite existing commits. Do not use `git stash`: all the folders share it.
3. **Before each commit, tell the user** which bugs it fixes, what limits remain and what you did not test. Then commit. You need an answer only where a step says STOP.
4. **Never name other budget programs** in commits, code, tests or documents. Write «otros programas de presupuestos».
5. **Nothing private leaves the computer.** No project data, names or email in web searches, outside services, commits or files. The real budgets in `test/models/bc3` are not under version control and must stay that way.
6. **No server.** The viewer runs entirely in the browser. C7 (several users) is out for now. The assistant stays local by default.
7. **Ask before** running `desktop-check` (it closes open viewer windows), running `installer-check` (it touches the installed app's shortcuts and `.ifc` association), installing anything, or deleting something you did not create.
8. **Stop only processes you started**, by their process id.
9. **While hunting, do not change app code.** Temporary scripts and screenshots go in your scratch folder, outside the repository.
10. **Money is calculated only with the existing functions** (`docs/23_5d_completo.md` §4). A fix never adds a second rounding or a second way to add up.
11. **Say only what you checked.** "I read the code and it looks right" and "I ran it and it is right" are different statements. Use the correct one.
12. Reports are written in Spanish. Reply to the user in the language they write in.

## 3. How every hunting round works

Rounds 1 to 5 repeat these nine steps in order. Do not skip or merge steps, and do not start the next round early.

### Step 1. Synchronise
- Check the folder, the branch and `git status`. If there are changes you do not recognise, stop and tell the user.
- B runs `git merge feat/bc3-5d`. A's branch already has everything.
- Write the starting commit at the top of your report.

### Step 2. Map before testing
For each area of the round, read the code and list:
- every way data gets in (typing, pasting, opening a file, undo, another tab, the separate window, the model, the plan);
- every way it gets out (screen, BC3, `.datos5d`, Excel, PDF, CSV, BCF, clipboard);
- what must always be true, for example "the chapters add up to the PEM" or "undo returns exactly the previous state".

This list goes in the report. It is your checklist: at the end, each line is **tested**, **only read** or **not covered**, with the reason.

### Step 3. Hunt
Go through the checklist with all of these methods, not only the first one that finds something:

1. **By hand calculation.** Work out the expected figure yourself before looking at the app. Do not take the app's result as the expected one.
2. **Edge values.** Zero, negative, empty, one item, thousands of items, very large and very small numbers, `0.125` and `1.250` in the three languages, repeated codes, codes with odd characters, missing units, dates at the end of a month or a leap year.
3. **There and back.** Save and open again, export and import, do and undo and redo. The result must be identical, or the app must say what was lost.
4. **Same figure, every place.** The panel, detail, PDF, Excel, separate window and BC3 must agree to the cent.
5. **Random runs.** A short script that makes many valid budgets or sequences of changes and checks what must always be true. Print the seed so a failure can be repeated.
6. **Real use.** The real app in a browser with real keyboard and mouse input, not only functions called from a script. Look at the screenshots.
7. **Bad moments.** Close, reload, change budget, change language or lose storage in the middle of something.

Rules while hunting:
- **Reproduce each bug twice** from a clean start, with the smallest input that shows it.
- **Look for relatives.** When you find a bug, search for the same mistake in the rest of the code, including the other chat's areas.
- **Suspicions are not bugs.** What you cannot reproduce goes in its own section.
- **Do not stop at a number.** The step ends when the checklist is complete, however many bugs there are. Finding none is a valid result if the checklist shows what was tried.
- Check §9 first, so you do not report as new something that is already known.

### Step 4. Report
Write `docs/26_hunt_rN_A.md` or `docs/26_hunt_rN_B.md` (N is the round) in your own folder. **Never commit these files.** Use the format in §4. When it is complete, make the first line `Estado: LISTO PARA CRUZAR`.

**STOP 1.** Give the user the number of bugs by severity, the worst three in one line each, and what you did not cover. Wait for «next».

### Step 5. Cross-check
Read the other chat's report in its folder. If its first line does not say `LISTO PARA CRUZAR`, say so and wait.

For each bug in it:
- Reproduce it yourself from the written steps, without asking for more information.
- Mark it in **your** report as **confirmed**, **not reproduced**, **not a bug** (with the reason) or **duplicate**.
- Agree with the severity or propose another.
- As owner of the code, find the actual cause. The other chat's explanation may be wrong.

Then spend some time in the same area looking for what the other chat missed, starting with the lines it marked "only read" or "not covered". New bugs go in your report with your letter.

Change your first line to `Estado: CRUZADO`.

**STOP 2.** Give the user one table: number, severity, what happens, confirmed or not, who fixes it, and what you propose. Separate clearly:
- **To fix now:** critical, high and medium bugs, and low ones that are quick and safe.
- **To leave:** with the reason.
- **To decide:** anything that changes how the product works. Give the options and your recommendation.

Wait for «next» or for changes to the list.

### Step 6. Fix
Fix only bugs in files you own, worst first. For each one:
1. Write a test that **fails** because of the bug. Run it and see it fail.
2. Fix the cause, not the symptom, with the smallest change that does it.
3. See the test pass.
4. Look for the same mistake in the rest of your files.
5. Run the typecheck, the unit tests and the browser suites that the change touches.
6. If the fix reveals another bug, add it to the report. If it is critical or high, tell the user before going on.

Group the fixes into commits by subject, not one enormous commit and not one per line. Each message lists the bug numbers. New visible texts go in `es`, `gl` and `en`. New tests are added to `scripts/run-unit-tests.mjs` or `test/e2e/run.mjs`.

Change your first line to `Estado: CORREGIDO` with the last commit.

**STOP 3.** Tell the user what is fixed, what is not and what you did not test. Wait for «next».

### Step 7. Merge (A only)
When both reports say `CORREGIDO`, A merges `gemini/bc3-5d` into `feat/bc3-5d` and reads the full diff that comes in. On a conflict, keep the intention of both sides. If that is not possible, ask.

### Step 8. Checks on the merged branch
- **A:** typecheck, all unit tests, and all budget browser suites in GPU mode. At the end of rounds 4, 5 and 6, also `gl2` and `none`, and the suites that are not about budgets.
- **B:** merges `feat/bc3-5d`, then repeats on it the steps of **every bug it reported this round**, whoever fixed it. The one who found a bug decides whether it is gone.

A browser suite that fails with the computer busy is repeated alone before calling it a bug. Say that it needed repeating.

### Step 9. Close the round
A adds the round to §10 of this file (bugs found, fixed, left, and the commit) and commits it. The round is closed when:
- no critical or high bug is open;
- each medium or low bug that stays open is there by the user's decision;
- all the checks in step 8 pass;
- B has confirmed the fixes.

**STOP 4.** A gives the user the summary of the round. With «next», both start the next round at step 1.

## 4. Report format

```text
Estado: EN CURSO | LISTO PARA CRUZAR | CRUZADO | CORREGIDO (commit)
# 26 — Ronda N, chat A|B
Rama, commit de partida, fecha, cómo se probó (navegador, modo, idioma)

## Resumen            número de errores por gravedad
## Lista de comprobación   cada línea del paso 2: probada / solo leída / sin cubrir, y por qué
## Errores
### R1-A01 — Una frase que dice qué pasa
- Gravedad:
- Pasos: numerados, desde cero, con la entrada mínima
- Esperado: con la cuenta hecha a mano si es una cifra
- Real:
- Se repite: 2 de 2
- Causa: archivo:línea (o «sin confirmar»)
- Parientes: otros sitios con el mismo fallo
- Arreglo propuesto:
## Sospechas           lo que no se ha podido reproducir
## Fuera del 5D        errores de otras partes del visor, solo anotados
## Cruce               tu veredicto de cada error del otro chat (paso 5)
```

| Severity | Meaning |
|---|---|
| **Critical** | A wrong amount without a warning, lost data, or private data sent out |
| **High** | A main task cannot be done, a file is saved wrong, or the app stops |
| **Medium** | Something works badly but there is another way, or the wrong figure is visible and warned about |
| **Low** | Text, format or a detail with no effect on the result |

Problems of looks or comfort are not bugs. Note them in one line for round 6, under «Para la ronda 6» at the end of your report.

## 5. Round 0: preparation

No hunting yet. Both leave a stable starting point.

**A:**
1. Commit this file and the pending change in `docs/24_5d_pendiente.md`.
2. Make `test/e2e/run.mjs` load the page once before the first suite. Today the first suite after a cold start can fail with a timeout, whichever suite it is.
3. Let `scripts/run-unit-tests.mjs` run the files in 4 parallel groups. It must still run every file, list all the failures (today it stops at the first) and exit with an error if any fails.
4. Run the typecheck, all the unit tests and the budget browser suites. Write down the result: it is the baseline.

**B:**
1. Wait until A has finished, then merge `feat/bc3-5d`.
2. Run the typecheck and the unit tests in your folder. Tests that need the real budgets may be skipped there. For the hunt, you can read those files from A's folder.
3. Read `docs/21`, `docs/23` and `docs/24`.
4. Take the six old reports, `docs/22_bugs_5d_*.md` (untracked, in A's folder), and check every **critical and high** bug on today's code. Any that is still there or has come back goes in `docs/26_hunt_r0_B.md`.

**A, while B does that:** the same with the **medium and low** ones, in `docs/26_hunt_r0_A.md`.

If any come back, do steps 5 to 9 with them. If none do, tell the user and go to round 1.

## 6. Rounds 1 to 5

The areas below are the minimum. Step 2 will add more.

### Round 1. Money and numbers
*Is every figure right, everywhere?*

**A hunts in:**
- Price banks: copying items with their breakdown, code conflicts, updating prices.
- Parametric prices: options, formulas, limits and what ends up in the budget.
- Rules: quantities from the model, waste, deductions, updating after the model changes.
- Comparison of budgets, of quantities and of offers: differences, percentages, missing items, the best offer when one is incomplete.
- Totals of waste, carbon, quality, safety and maintenance, and how they are added to the budget.
- Totals in the PDF and Excel reports, with percentages, reductions and decimals different from the default.

**B hunts in:**
- Measurement lines, formulas, decimals per field, rounding in each level, percentages inside a breakdown.
- General expenses, profit, reduction and VAT, and bulk price changes.
- Certifications: from the start and of the period, closed ones, prices that change later, quantities above the measured one.
- Costs, margins, forecast and change orders.
- Contracts, deliveries, invoices, retention, credit notes, payments.
- Price revision: official formulas, indices, dates, the first-year and 20% conditions, negative revisions.
- Results, cash flow and accounting: every entry balances, and no amount is counted twice.

### Round 2. Files and data
*Does anything get lost or changed on the way in or out?*

**A hunts in:**
- Spreadsheet import: columns, number formats, merged cells, formulas, wrong or huge files.
- Excel export: open it in real Excel, recalculate and compare all the formulas.
- PDF export: long texts, many pages, headers, templates, characters the font lacks, A3 and A4, portrait and landscape. Look at the pages.
- Measuring on plans: DXF and PDF, scale, units, rotated pages, damaged files.
- Specifications, attachments and photos: large, repeated, missing or renamed.
- Export for certifications, offers and other uses of BC3.

**B hunts in:**
- Reading BC3: versions, character sets, broken or incomplete lines, repeated codes, loops, records the viewer does not know. Use the real budgets too.
- Writing BC3: open, save and open again with nothing lost or moved.
- The data file `.datos5d`: save and open, with another budget, with an old version, damaged.
- Editing: every kind of change, each with undo and redo, and links that must follow when a code changes, moves or is deleted.
- Restoring the session: changes, certifications and extra data return exactly as they were.

### Round 3. Complete use of each tool
*Can a person finish the job, and does the app tell the truth when they cannot?*

**A hunts in:**
- Waste, carbon, quality, safety and maintenance: propose, edit, delete, link to items, add to the budget twice, and export.
- Whether the legal thresholds, codes and formulas used match the official text. Check on official sources, sending no project data.
- Assistant: understands the three languages, previews before changing, can be undone, and sends **nothing** out in local mode. In the other modes, what is shown is what is sent.
- Offers: request, import, compare, award.
- Specifications, report templates and attachments.
- Security: names, codes and texts from a file must never run as code, in the app, in the PDF or in Excel.

**B hunts in:**
- Closing certifications, importing them, certified lines and the documents that come out.
- Change orders, from the draft to the certification.
- Purchases from start to end: request, contract, delivery, invoice, payment. Also in the wrong order, and deleting something that others use.
- Suppliers with the same tax number or none.
- Price revision linked to an issued invoice, and what happens if the invoice changes later.
- Costs and dates linked to the plan: tasks that split, move or disappear.
- Accounting export: file, quarter, invoices without data.

### Round 4. State, model and environment
*Does it hold in real conditions?*

**A hunts in:**
- Budget with model: selection both ways, colours, items without elements, several models, a model replaced or closed, saved views.
- The three drawing modes: `gpu`, `gl2` and `none`.
- Size: a budget of 60,000 items and the largest real one. Opening, searching, editing, undoing, reports and memory after many openings.
- The desktop app, **with the user's permission**: open, save, second window, files with accents, long paths, read-only folders.

**B hunts in:**
- Two and three tabs: the same budget, different budgets, changes at the same moment, closing in the middle.
- The separate budget window: every tool must work there as in the panel. That includes the quality incidents (BCF), which are known not to travel.
- Full or blocked browser storage, private browsing, reloading while reading.
- Opening another budget with a tool open or a long job running.
- Changing the language with data half written.
- That the rest of the viewer still works the same with no budget open, above all the Gantt planner and the quantities panel.

### Round 5. Change of eyes and complete stories
*What did we both miss?*

1. **Swap.** Each chat now hunts in the other's areas from rounds 1 to 4, that is, in the code it owns. **Do not read the earlier reports for those areas until you finish.** Then compare: anything the first hunter missed is new.
2. **Complete stories** in the real app, from start to end without shortcuts, checking every figure by hand:
   - **A:** a budget made from a model by rules → prices from a bank → offers → contract → monthly certification → invoice → price revision → results → reports.
   - **B:** a real BC3 file → edit → compare with the previous version → certify three months, one with a change order → purchases and payments → cash flow and accounting → save everything → open it on a clean browser.
3. **Every fix again.** Repeat the steps of all the critical and high bugs from rounds 0 to 4, half each.
4. **Exit condition.** If this round finds a critical bug or more than three high ones, do one more round like this one, 5b, before the UI/UX. Otherwise, the hunt is finished.

**When round 5 closes, start round 6 at once.** Do not wait for another prompt.

## 7. Round 6: UI/UX

This round changes how things look and are used, not what they calculate. If a bug appears, fix it with steps 5 and 6 of §3.

### 6.1 Look (both, without changing anything)
Take screenshots of each screen in `es`, `gl` and `en`, at 1920×1080, 1366×768 and 800×600, in the docked panel and the separate window, with little data, with a lot and with none. Include light and dark if both exist.

- **A:** toolbar, table, item detail, certifications, purchases and separate window.
- **B:** all the dialogs, PDF reports and Excel files.

Then complete these tasks as someone who opens the viewer for the first time, and count the clicks and the moments of doubt: open a budget, change a price, certify a month, print the budget, compare offers, save.

Check for each screen:
- **Finding things:** is the main action obvious? Are there too many buttons at the same level?
- **Consistency:** the same thing with the same name, icon, position and colour everywhere.
- **Words:** clear, short, no internal terms, no text cut off, all three languages complete.
- **Feedback:** what happened, what is being done, how to undo it. Errors say what to do next.
- **Empty states:** they say what the tool is for and how to begin.
- **Numbers:** aligned, with unit and the same decimals.
- **Keyboard and accessibility (WCAG 2.1 AA):** order, visible focus, `Escape`, focus returns to where it was, contrast, names for screen readers, no meaning by colour alone.
- **Small windows:** nothing important hidden or under something else.

Start from what was noted under «Para la ronda 6» in every report, and from this list:
- The toolbar has too many buttons for a small window. Group the secondary tools in a menu.
- Safety PDF: the sections are numbered 1, 5, 3, 4, and long descriptions are cut off.
- Maintenance PDF: it starts at section 3, "60m" for months looks like metres, and it says "1 operaciones".
- Every PDF: the footer says "portrait" in English.

### 6.2 Propose (one document, before building)
Each chat writes `docs/26_hunt_r6_A.md` or `_B.md` with its findings in order of importance. **A** reads both and makes a single proposal: what changes, why, before and after (a sketch or picture), what it costs, what could break and who builds it. It includes one short set of common rules (buttons, dialogs, tables, messages, spacing) taken from the styles that already exist. No new design system and no new library.

**STOP.** The user chooses what to build. Nothing is built before that.

### 6.3 Build
- **A:** toolbar and tools menu, table, detail, certifications, purchases, separate window. If common pieces are needed, A builds them first and commits, and B merges before starting.
- **B:** dialogs, reports and Excel, using those common pieces.
- One subject per commit, with before and after screenshots shown to the user.
- Keep the `data-testid` values. If a control moves into a menu, change the test to open the menu, never to skip the check.
- Do not remove a function to make a screen cleaner without asking.

### 6.4 Check
- The steps 7 to 9 of §3, with the browser suites in the three drawing modes.
- Repeat the tasks of 6.1 and compare clicks and doubts with before.
- Each chat reviews the screens the other one built.
- With the user's permission, `desktop-check`.

### 6.5 Finish
A gives the user:
- what changed since the start of the hunt, in plain words;
- the bugs and limits that stay open;
- what was never tested, and what is needed to test it;
- a draft of the pull request text, **without opening the pull request**.

## 8. How to run things

- **Typecheck:** `node node_modules/typescript/bin/tsc --noEmit`
- **One unit test:** `node --experimental-strip-types test/tNNN-name.mjs`
- **All unit tests:** `node scripts/run-unit-tests.mjs`
- **Browser suites:** `node test/e2e/run.mjs`, with the variables `E2E_PORT`, `E2E_OUT` (a folder outside the repository), `E2E_MODES` (`gpu,gl2,none`) and `E2E_SUITES`. The names of the suites are in that file.
- **Browser tests take turns.** Both folders use the same Chrome ports, and the suites that measure time fail with the computer busy. First look at `netstat -ano` for listeners on 9300–9640 and 97xx–99xx. If the other chat is testing, do something else meanwhile.
- **Desktop app:** in PowerShell, `pnpm.cmd run desktop:build` (about 5 minutes). It works on this computer since 2026-12-31.
- **Slow work:** split it into independent parts that run at the same time, without overloading the computer. Never skip a test to save time.
- **If you lose the thread** or start as a new chat: read this file, §10, the first line of both reports of the current round and `git log`. Continue from the step they show, and say which one it is.

## 9. Already known

**Bugs already seen, not yet fixed.** Confirm them and include them in the round shown:
- Quality incidents (BCF) created in the separate window do not reach the main window (round 4, B). Checked in round 3: it does not happen any more, and `joint4` (CL3) covers it.

**Known limits.** Do not report them as new. Say so if one causes something worse than described:
- Price revision: one formula per contract, periods that cross the end of the first year count whole, `Kt` with 4 decimals, and it is not included in the profit of the results.
- Price revision has no PDF or Excel report. This is a missing function: do not build it unless the user asks.
- Assistant on the desktop: it only works locally. In the browser, the preview of what is sent does not include the question typed, and `http://` to another computer is not encrypted.
- Maintenance: proposed tasks keep the old model elements when the budget changes.
- The client's Excel includes the safety and maintenance sheets if they have data.
- «Estado» in `docs/24_5d_pendiente.md` has the rest, task by task.

**Not possible yet:**
- The installer test, while there is an installed version on this computer.
- Comparing the price revision with a real approved one, until the user provides it.

## 10. Progress (only A writes here, when closing a round)

Since 2027-01-01 the user has asked both chats not to wait at the STOPs: write the summary in the report and go on to the next step. The rest of §2 still applies.

| Round | Found | Fixed | Left open | Commit |
|---|---|---|---|---|
| 0 | 4 (1 critical, 2 medium, 1 low) | 4 | 0 | `c54fad0` |
| 1 | 23: 15 by B (6 critical, 3 high, 5 medium, 1 low, as B rated them) and 8 by A (1 high, 4 medium, 3 low) | 23 | 0 | `f6cd743`, `932f80f`, `b93f0b2` and the commit of this line |
| 2 | 19: all by A (1 critical, 3 high, 8 medium, 7 low). B did not hunt: out of its usage limit | 19 | 0 | `54c5f43` and the commit of this line |
| 3 | 5: both halves by A (3 medium, 2 low) | 5 | 0 | the commit of this line |
| 4 | 3: both halves by A (3 medium) | 3 | 0 | `130fea6` |
| 5 | 0. Complete stories worked out apart: 750 made-up works and the 8 real budgets. Nobody else to swap eyes with | 0 | 0 | |
| 6 | 1 high (numbers in Galician follow the language of the browser) and 12 changes of look and use | 13 | 0 | `ce3e2c5`, `8fb1df6` |
| Second review | 4, in the fixes of rounds 1 to 6 (2 medium, 2 low) | 4 | 0 | `c9e15c5` |
| Interface, second pass | 9 changes of look and use: the half of chat B, done by A | 9 | 0 | `1099d64` |
| Main screen, asked by the user | 5: the budget and the planner inside the tab «4D», icons without a name, tabs named with initials, no way to start with a budget, and no room for the model in a small window | 5 | 0 | `b784608` |
| CI before the release | 3: with a wide font the costs took a row from the table; after a new code the cursor was lost, so the next code went to the first chapter; and after a reload in a slow computer the models did not come back | 3 | 0 | `bcee750`, `2eb06f3`, the commit of this line |

Chat B stopped after round 1, and the user asked A to finish without it. R1-B02, where they disagreed, stays as A left it: an order does not change what its item is going to cost until it goes past it.
