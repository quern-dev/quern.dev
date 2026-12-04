---
title: "Letting an agent read Instruments traces: what we measured in Quern"
description: "How Quern applies the lessons of Antoine van der Lee's post on parsing Instruments traces with AI agents, with timings from the largest traces Quern records."
date: 2026-12-03
---
Antoine van der Lee's post [Parse Xcode Instruments traces with AI agents](https://www.avanderlee.com/ai-development/xctrace-parse-xcode-instruments-traces-with-ai-agents/) is worth reading if you point coding agents at performance problems. He gave an agent a trace and timed how it got on. The main lessons:

- **Parse the trace in code, once, and give the agent only the findings.** His agent wrote new parsing scripts on every run. Three runs on the same trace took 20 to 30 minutes each and found different issues each time.
- **Watch the context.** A loaded trace took about 160K tokens of a 300K window. A summary took about 20K.
- **xctrace is slow to ask.** It opens the whole trace on every call. A query that returned about 1 KB took 12 to 16 seconds on a 334 MB trace.
- **Use the new tools.** Xcode 27.2 added `xctrace toc`, `show` and `triage`. `triage` needs the Hangs and Time Profiler instruments.

Quern, an open-source debug server that lets agents drive iOS simulators and devices, lets an agent profile an app through MCP tools. We built that during the same weeks, ran into the same problems, and reached mostly the same answers. This post goes through how Quern applies each lesson, with measurements from the largest traces it allows.

## Parse once, in code

The agent never parses a trace. `start_profile` records the app with `xctrace record`, and `stop_profile` returns a summary that Quern's own code reads out of the trace:

- **For a hang:** its start, duration and type, and whether the main thread was blocked or busy. A blocked hang gets the system calls it waited in, and a busy one gets the heaviest stack of its CPU samples. This comes from `xctrace triage`, which reads the ten longest, plus one call-tree `show` each for up to three of them.
- **For CPU:** the functions most often on CPU, and the app's own function nearest each sample.
- **For memory:** what leaked, by type, and what the heap kept.
- **For the newer templates** (SwiftUI, Swift Concurrency, Logging, File Activity, Data Persistence, Power Profiler): the first 20 rows of the details that matter, read with `xctrace show`. Each section includes the exact `query_profile` call that returns the rest.

The code is the same every time, so the answer is too. The article points out that when a run stops finding an issue, the issue may have been fixed, or the agent may have looked somewhere else. With a fixed parser, the second cause is gone: a difference between two summaries comes from the recordings, not from where the agent happened to look. That still isn't proof of a fix. The summary keeps only the ten longest hangs, so a hang can drop out behind ten longer ones, and a recording that never reached the slow path won't show it. Confirming a fix still means recording the same steps again and asking `query_profile` for the rest.

## Keep the context small

The summary is short because the trace isn't. Here is what Quern's summary weighed against the raw xctrace output it was read from, for the largest recording of each kind that Quern allows:

| Recording | Trace | Raw output read | Summary | Smaller by |
|---|---|---|---|---|
| Hangs, 300 s, simulator | 26 MB | 5.4 M characters | 6.5 K | 841× |
| Hangs, 300 s, iPhone 11 | 45 MB | 13.2 M characters | 6.2 K | 2,130× |
| SwiftUI, 60 s, iPhone 11 | 206 MB | 43.2 M characters | 8.0 K | 5,400× |
| Leaks + Allocations, 120 s, simulator | 205 MB | 0.76 M characters | 4.4 K | 172× |

At roughly four characters per token, every summary comes in under about 2,000 tokens. The same rough count puts the hangs trace's time-profile export alone at 1.3 million tokens on a simulator, and 3.3 million on the phone.

To go deeper, the agent calls `query_profile`, which wraps `xctrace export --toc`, `toc` and `show` and caps every answer at 20,000 characters by default. Each answer says when it was cut, and by how much. A call tree can be cut down by quern before the cap applies:

| Question (iPhone 11 hangs trace) | Time | Returned | Whole |
|---|---|---|---|
| table of contents | 1.0 s | 2.0 K characters | 2.0 K |
| call tree, rows of 5% or more | 2.3 s | 8.4 K | 8.4 K |
| whole call tree, capped | 2.2 s | 19.5 K | 4.9 M |

One question is expensive no matter how it is asked: where each leak came from. Answering it means reading every live allocation's stack. That is the Allocations List detail, 206 MB of XML for a 40 s simulator recording, so Quern streams it through a parser and drops each row once read. It does this only when asked, and keeps the answer. On the 120 s recording, the first ask took 25.5 s and the second returned at once.

## How slow is xctrace?

Less slow than the article found, on this machine. We timed each call Quern's summary makes, twice, by running the same commands on the same traces (Mac mini, M4, 16 GB, macOS 27.2.1, Xcode 27.2):

| Call | Simulator hangs (26 MB) | iPhone hangs (45 MB) | SwiftUI (206 MB) | Memory (205 MB) |
|---|---|---|---|---|
| `export --toc` | 1.9 s | 2.0–2.1 s | 2.0 s | 2.2–2.3 s |
| export `potential-hangs` | 1.9 s | 2.0 s | 2.0–2.1 s | – |
| export `time-profile` | 2.4 s | 3.3 s | 6.4–8.6 s | – |
| `triage --style hangs` | 1.3–1.4 s | 1.5 s | 1.0 s | – |
| `show` one hang's call tree | 1.0 s | 1.3–1.5 s | – | – |
| `show` SwiftUI Long Updates | – | – | 1.0 s | – |
| export Leaks / Statistics | – | – | – | 2.3–2.4 s |

Each call costs about 2 s just to open the trace. The 334 MB trace in the article took 12 to 16 s; our traces are smaller, and the machines differ. Either way, the article's point holds: every question reopens the whole trace. Quern answers that by making a fixed set of calls once, at the stop, and storing what they found.

Here is what `stop_profile` costs from the moment it's called:

| Recording | Stop → summary | Quern's own reading |
|---|---|---|
| Hangs, 300 s, simulator | 47.8 s | 11.5 s |
| Hangs, 300 s, iPhone 11 | 33.3 s | 14.8 s |
| SwiftUI, 60 s, iPhone 11 | 25.1 s | 15.4 s |
| Leaks + Allocations, 120 s, simulator | 17.4 s | 7.9 s |

"Quern's own reading" is the time from the trace's last write to the summary's. The rest of each stop is xctrace saving the trace. Every summary call ran well inside Quern's 120 s limit for any single xctrace call.

## Pitfalls the article doesn't cover

Some things we only learned by measuring:

- **Exported XML deduplicates.** A frame, a binary or a thread is written once with an `id`, and every later use is a `ref`. A parser that only reads the element in front of it gets the first sample right and the rest blank.
- **`show` doesn't escape `|`.** A cell holding a Swift operator, or a signpost name with a pipe in it, adds a column to its markdown row. Quern counts such rows in `rows_unreadable` rather than putting values under the wrong titles.
- **Some templates refuse the simulator.** The simulator recorded no SwiftUI data at all, and it refused Power Profiler and Animation Hitches outright. Quern refuses those presets on a simulator before recording, rather than handing back an empty trace.
- **`--window` doesn't shrink every trace.** A flight-recorder window kept 10 s of a 30 s recording for most templates. For Leaks and for SwiftUI it kept everything (all 32 s, 218 MB, on the iPhone), so Quern refuses `window_s` for those.
- **The Leaks template as shipped records every retain and release.** That came to 1.2 GB a minute on a simulator, against about 150 MB in 40 s with reference counts off, so Quern turns them off.
- **Stripped builds lose their names.** xctrace names a stripped build's own frames only from a dSYM that Spotlight has indexed. Otherwise every app frame is a bare address. On Xcode 27.2, `xctrace symbolicate` afterwards named 18 of the 48 bare frames and missed the hottest; Xcode 27.3's release notes list that as fixed. Quern names them itself with `atos`, from a dSYM it finds by the binary's UUID or one the agent passes in.

## Where agents still read traces themselves

Sometimes an agent has a trace Quern didn't record, or wants a detail Quern's summary doesn't cover. For that, Apple now ships help of its own. On Xcode 27.2, `xcrun agent skills export --output-dir <dir>` writes Apple's skill for reading `.trace` files. Xcode 27.3's release notes add two "specialists" for coding agents: one for xctrace's export and filtering options, and one for finding and fixing hangs. Quern's agent guide points to Apple's skill for that case rather than copying its text.

## Caveats

- These are one machine's numbers, on Quern's own probe app.
- Each call was timed twice, and each recording was made once.
- The traces are the largest Quern allows, not the largest Instruments can make: 300 s for hangs, 60 s for SwiftUI, 120 s for memory.

What carries over is the shape of the answer: a fixed set of xctrace calls made once, findings in a few thousand characters, and a capped way to dig further. The article reached the same conclusion: move the parsing into code, and keep an eye on what the analysis costs the context.
