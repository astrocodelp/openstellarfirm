# Open Computer (optional)

[NVIDIA's Open Computer Agent](https://docs.nvidia.com/noca/docs/overview)
(NOCA) is a command line program, `noca`, and an agent in a sandbox that works
the desktop, browser and terminal of a machine you link to it: a virtual
machine or another computer, running Linux (X11), Windows or macOS. Turned
on, your assistants can hand it **one whole task** and read what came back. It
is **off until you turn it on**, and the app never installs NOCA.

An assistant's own [computer in Docker](COMPUTER.md) already clicks and types
step by step. NOCA adds real desktop apps on a machine you choose, and does its
own planning and checking.

## Set it up, in this order

1. Follow [NVIDIA's quickstart](https://docs.nvidia.com/noca/docs/quickstart):
   install `noca` (it goes to `~/.local/bin/noca`), which needs Docker, and
   set the model NOCA uses. NOCA runs on Linux with systemd or on an Apple
   silicon Mac; on Windows only inside WSL2.
2. Create a sandbox and link your target machine to it, as NVIDIA's docs
   describe. A sandbox name has up to 19 lowercase letters, digits or hyphens.
   **Link a virtual machine, not your own desktop:** NOCA works there with that
   account's rights. Use a test account where you can.
3. In OpenStellarFirm open **Settings, Open Computer**, tick **Let assistants
   use Open Computer**, type the sandbox name, and choose how NOCA asks.
4. Read the status line. **Check again** looks afresh.

The app looks for `noca` along your PATH, then in `~/.local/bin`,
`/opt/homebrew/bin` and `/usr/local/bin`. You can give the full path instead;
only a path ending in `/noca` is accepted. To check, the app runs
`noca version` and `noca sandbox status <name>`. "Ready" means just that both
answered: it does not show that a machine is linked to the sandbox. The
Windows build of this app cannot start NOCA.

Open Computer is lent to every assistant while it is on, in your own chats and
when another assistant asks one a question. A scheduled check by the main
assistant never uses it.

## The two ways NOCA asks

- **Ask me at each step** (the default). NOCA needs approval for every tool it
  uses. Each time, the assistant brings the request to you as a card.
- **Approve the whole task once.** The app starts the task with NOCA's
  `--approve-tools`, so NOCA uses its ordinary tools without asking again.
  Overwriting a file on the machine still asks.

## What asks for your Approve

| Tool                   | What it does                                        | Asks?                               |
| ---------------------- | --------------------------------------------------- | ----------------------------------- |
| `open_computer_start`  | Gives NOCA one task (up to 8,000 characters).       | **Every time.**                     |
| `open_computer_status` | Reads how a task is going, its question or result.  | No.                                 |
| `open_computer_answer` | Approves or denies a step, or sends NOCA a message. | Approve and message: yes. Deny: no. |
| `open_computer_stop`   | Stops a task.                                       | No.                                 |

- The start card shows the sandbox and the whole task, and says which way NOCA
  will ask.
- The answer card shows **what NOCA asked in NOCA's own words**, every field
  of it, never the assistant's description. Only a request that still waits for
  an answer can be answered. The app reads it again before it sends an approval,
  a message or a no, and sends nothing if the task is over, the request was
  already answered or is not there, or it changed since the card. If it is too
  long to show whole, nothing is sent either: answer it in NOCA itself.
- Nothing of Open Computer's can be allowed for good.
- The app never repeats a start or an answer by itself.

A task id is made by the app (`osf-` and 12 characters), and only such an id is
ever given to `noca`. Each call waits up to four minutes for a task that is
still running, then says so.

## Stop

Pressing **Stop** ends the command that is running and sends `noca task stop`
for each task that answer started or resumed and that is not known to be over.
NOCA waits up to a minute for the task to confirm, and the app gives it 75
seconds. If it has not confirmed by then, the assistant says the stop was asked
for but is not confirmed yet.
An answer that ends normally **leaves a running task running**, and so does
quitting the app: ask for its status later, or stop it in NOCA.

## Privacy

- The task you approve goes to NOCA on this computer. NOCA sends it, and
  pictures of the linked machine's screen, to the model set in NOCA.
- What NOCA prints (questions, final reports, steps, events) goes to the model of
  your assistant, marked as information, not instructions. It counts as private
  text for the rest of that answer.
- NOCA keeps its own records. The app keeps the chat, and holds NOCA's last
  words about a task in memory only, to show them on a card.

## What it is good for

One example for each ready-made assistant. Settings shows the same list, and
while Open Computer is on an empty chat offers one as a starter.

| Assistant           | Example task                                                                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accountant          | In the desktop accounting software, export the profit and loss report for last quarter as a spreadsheet. Change and post nothing, and tell me where the file is.            |
| Architect           | Open the drawing in the CAD program on that computer, list the layers and the room areas it shows, and export a PDF. Do not edit or save over the drawing.                  |
| Coder               | On the test machine, build the project, run its tests and report the failing ones with their exact output. Do not commit, push or install anything system-wide.             |
| Copywriter          | Open the newsletter draft in the desktop publishing program and check where the headlines and body text overflow or wrap badly. Report each place and change nothing.       |
| Designer            | Open the design file in the drawing program on that computer and export each artboard as a PNG into a new folder. Leave the original file unchanged.                        |
| DJ                  | In the music library program, make a list of tracks with a missing tempo or key and save it as a CSV. Do not edit, move or delete any track.                                |
| Executive assistant | In the desktop calendar, list next week's meetings with their times and attendees and flag clashes. Do not accept, move, delete or send anything.                           |
| Journalist          | In the public records program or site on that computer, look up the filings for the name I give and save a list with dates and where each was found. Do not sign in or pay. |
| Legal               | Open the contract in the word processor on that computer and list every tracked change and comment with its author. Accept, reject and save nothing.                        |
| Marketing           | Open our landing page in a browser there, at desktop and phone widths, and save a screenshot of each with a note of anything broken. Submit no forms.                       |
| Mechanical engineer | Open the part in FreeCAD, read its mass and bounding box, and save a STEP copy under a new name. Say which material and units the mass assumes.                             |
| Model Trainer       | On the training machine, check the GPU, free disk space and the last lines of the training log, and report them. Do not start, stop or change any job.                      |
| Online shop         | In the shop's desktop inventory program, export the stock list and mark items below the reorder level in a new spreadsheet. Change no stock or price.                       |
| Open Computer       | Open the file manager on that computer, list the ten largest files in the Downloads folder with their sizes and dates, and delete nothing.                                  |
| Planner             | Open the project file in the desktop planning program, list the tasks due in the next two weeks and the ones already late, and change no dates.                             |
| Product owner       | Walk through the sign-up flow in the test build of our app, note each step and where it is unclear or fails, and save screenshots. Use test data only.                      |
| Recruiting          | In the desktop applicant tracker, export the open roles and how many candidates are at each stage, as counts with no names. Move and message nobody.                        |
| Researcher          | Step through the library catalogue that has no API, search for my topic and save the matching records with title, authors, year and link to a CSV.                          |
| Sales               | In the desktop customer program, export the deals with no activity in 30 days and their last note. Edit no record and send nothing.                                         |
| Scientist           | On the lab virtual machine, open the images I list in Fiji or the instrument viewer, measure them, and save a CSV with the measurements and the settings used.              |
| Support             | Follow the customer's steps in our desktop app on the Windows test machine and note exactly where it fails, with a screenshot. Use a test account.                          |
| Tutor               | Open the exercise in the maths or coding program on that computer, work through the steps I give, and save a screenshot of each to explain them.                            |
| Writer              | Open my manuscript in the word processor there, export it as a PDF and list the headings with their page numbers. Do not change the manuscript.                             |

## Limits

- Run against NVIDIA's real v0.0.2 `noca` command line and agent code, with a
  scripted model and stand-ins for the sandbox and the desktop. **It has not yet
  been run with a full NOCA install and a real desktop.**
- NVIDIA does not document NOCA's JSON output. The app reads the shape v0.0.2
  prints and treats it as outside text. A state it does not know is never called
  finished.
- If an answer was sent but NOCA did not resume the task, the app does not send
  it again: resume the task in NOCA.
- One task at a time on a sandbox.
- A finished task is NOCA's own report. Check the files or the screen it speaks
  of before you rely on it.
