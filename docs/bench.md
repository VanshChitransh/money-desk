# Benchmark: concurrent vs serial

Raw output of `npm run bench`, run on 28 Nov 2026 (00:40 IST), copied from the git-ignored `out/bench.md`. Re-run it yourself in about 80 s; numbers move by about ±1 s between runs, so they differ slightly from the README table, which came from an earlier run.

## Each run (3 pairs, alternating order)

```
bench: MARKET=in, 3 pairs (alternating order), TIME_SCALE=0.02, LATENCY_MS=40 per model call
  pair 1 concurrent reply p50 8.3 s, p90 10.5 s, paid by close 5/9, backlog 7, max model calls at once 10, story OK
  pair 1 serial     reply p50 117.3 s, p90 174.5 s, paid by close 0/9, backlog 15, max model calls at once 1, story OK
  pair 2 serial     reply p50 118.0 s, p90 174.5 s, paid by close 0/9, backlog 15, max model calls at once 1, story OK
  pair 2 concurrent reply p50 8.3 s, p90 10.5 s, paid by close 5/9, backlog 8, max model calls at once 10, story OK
  pair 3 concurrent reply p50 8.3 s, p90 10.4 s, paid by close 5/9, backlog 8, max model calls at once 11, story OK
  pair 3 serial     reply p50 117.7 s, p90 174.6 s, paid by close 0/9, backlog 15, max model calls at once 1, story OK
```

## Medians

Same seeded evening (MARKET=in, 15 scripted chats), same agents/prompts/tools/guards, mock model 40 ms real per call at TIME_SCALE 0.02 (= 2 shop s per call). Medians of 3 runs each, alternating order. Times are shop (virtual) seconds.

| mode | reply wait p50 | reply wait p90 | orders paid by doors-close (180 s) | max chats waiting | day closed at | wall | max model calls at once | STORY CHECK |
|---|---|---|---|---|---|---|---|---|
| concurrent | 8.3 s | 10.5 s | 5 / 9 | 8 | 250.1 s | 5.2 s | 10 | 3/3 OK |
| serial | 117.7 s | 174.5 s | 0 / 9 | 15 | 991.1 s | 20.0 s | 1 | 3/3 OK |
