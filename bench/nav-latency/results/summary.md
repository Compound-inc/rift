# Navigation latency: Zero vs prefetching

Sources: `2026-12-02T19-36-07-321Z.json`, `2026-12-02T20-31-33-984Z-zero-compressed.json`. 90 sessions, 3 failed. Times are medians in ms (p95 in brackets).

## Local (0 ms)

| Mode | No hover | Hover 150 | Hover 400 | First visits <100 ms | Revisit | Cold sidebar | Deep link (new browser) | Reload | Rename (other client) | Payload KB |
|---|---|---|---|---|---|---|---|---|---|---|
| Zero (as Rift ships it: hover preload) | 45 (60) | 15 (22) | 14 (23) | 100% | 15 | 255 | 229 | 98 | 42 | 1751 |
| Zero + preload every sidebar thread | 15 (27) | 15 (24) | 14 (24) | 100% | 15 | 285 | 212 | 175 | 41 | 4388 |
| Plain fetch, no prefetch | 28 (37) | 29 (31) | 30 (32) | 100% | 15 | 169 | 97 | 44 | never | 2179 |
| Router hover preload (TanStack intent) | 30 (35) | 14 (25) | 14 (19) | 100% | 15 | 183 | 105 | 50 | never | 1109 |
| Hover + prefetch all + persisted cache | 15 (23) | 14 (21) | 14 (21) | 100% | 15 | 196 | 79 | 55 | 8495 | 3967 |

## Same region (20 ms RTT)

| Mode | No hover | Hover 150 | Hover 400 | First visits <100 ms | Revisit | Cold sidebar | Deep link (new browser) | Reload | Rename (other client) | Payload KB |
|---|---|---|---|---|---|---|---|---|---|---|
| Zero (as Rift ships it: hover preload) | 61 (79) | 14 (22) | 13 (22) | 100% | 15 | 327 | 288 | 117 | 55 | 1751 |
| Zero + preload every sidebar thread | 14 (25) | 15 (20) | 13 (23) | 100% | 14 | 356 | 293 | 181 | 57 | 4388 |
| Plain fetch, no prefetch | 45 (57) | 46 (47) | 45 (47) | 100% | 14 | 221 | 155 | 100 | never | 2179 |
| Router hover preload (TanStack intent) | 44 (49) | 14 (21) | 13 (23) | 100% | 14 | 200 | 155 | 88 | never | 1109 |
| Hover + prefetch all + persisted cache | 14 (24) | 15 (20) | 13 (22) | 100% | 14 | 236 | 154 | 98 | 8513 | 3967 |

## Cross-region (80 ms RTT)

| Mode | No hover | Hover 150 | Hover 400 | First visits <100 ms | Revisit | Cold sidebar | Deep link (new browser) | Reload | Rename (other client) | Payload KB |
|---|---|---|---|---|---|---|---|---|---|---|
| Zero (as Rift ships it: hover preload) | 127 (142) | 16 (23) | 13 (21) | 72% | 14 | 699 | 623 | 173 | 119 | 1751 |
| Zero + preload every sidebar thread | 15 (25) | 15 (20) | 13 (23) | 100% | 14 | 754 | 599 | 221 | 129 | 4388 |
| Plain fetch, no prefetch | 100 (117) | 100 (113) | 100 (113) | 49% | 15 | 547 | 413 | 221 | never | 2179 |
| Router hover preload (TanStack intent) | 99 (112) | 15 (26) | 13 (22) | 86% | 15 | 496 | 419 | 222 | never | 1109 |
| Hover + prefetch all + persisted cache | 13 (22) | 15 (19) | 13 (26) | 100% | 15 | 549 | 425 | 234 | 8579 | 3967 |
| Zero, WebSocket compression on | 127 (149) | 14 (21) | 13 (23) | 69% | 15 | 761 | 648 | 184 | 131 | 1751 |
| Zero eager, WebSocket compression on | 16 (26) | 15 (22) | 13 (22) | 100% | 15 | 760 | 633 | 243 | 127 | 4388 |

## 4G phone (150 ms, 9 Mbps, 4× CPU)

| Mode | No hover | Hover 150 | Hover 400 | First visits <100 ms | Revisit | Cold sidebar | Deep link (new browser) | Reload | Rename (other client) | Payload KB |
|---|---|---|---|---|---|---|---|---|---|---|
| Zero (as Rift ships it: hover preload) | 229 (299) | 38 (113) | 22 (65) | 63% | 31 | 1552 | 1437 | 412 | 200 | 1751 |
| Zero + preload every sidebar thread | 32 (1810) | 37 (55) | 23 (66) | 96% | 35 | 1517 | 1449 | 579 | 2455 | 4388 |
| Plain fetch, no prefetch | 188 (231) | 190 (203) | 187 (206) | 0% | 34 | 1060 | 898 | 426 | never | 2179 |
| Router hover preload (TanStack intent) | 185 (225) | 51 (70) | 23 (62) | 67% | 35 | 1059 | 881 | 428 | never | 1109 |
| Hover + prefetch all + persisted cache | 31 (225) | 36 (55) | 22 (61) | 96% | 30 | 1129 | 882 | 471 | 8639 | 3967 |
| Zero, WebSocket compression on | 210 (256) | 39 (50) | 22 (65) | 67% | 36 | 1467 | 1430 | 427 | 202 | 1751 |
| Zero eager, WebSocket compression on | 31 (81) | 37 (52) | 23 (64) | 100% | 31 | 1547 | 1424 | 588 | 204 | 4388 |

## Poor 3G (400 ms, 1.6 Mbps, 4× CPU)

| Mode | No hover | Hover 150 | Hover 400 | First visits <100 ms | Revisit | Cold sidebar | Deep link (new browser) | Reload | Rename (other client) | Payload KB |
|---|---|---|---|---|---|---|---|---|---|---|
| Zero (as Rift ships it: hover preload) | 671 (884) | 451 (976) | 48 (519) | 21% | 31 | 3831 | 3764 | 684 | 472 | 1659 |
| Zero + preload every sidebar thread | 35 (17729) | 40 (56) | 23 (67) | 94% | 31 | 3841 | 3784 | 859 | 18387 | 4388 |
| Plain fetch, no prefetch | 464 (535) | 478 (522) | 447 (542) | 0% | 37 | 2523 | 2379 | 998 | never | 2119 |
| Router hover preload (TanStack intent) | 468 (531) | 335 (396) | 68 (133) | 29% | 33 | 2642 | 2393 | 991 | never | 1109 |
| Hover + prefetch all + persisted cache | 40 (554) | 44 (380) | 22 (64) | 83% | 31 | 2580 | 2386 | 1036 | 8899 | 3967 |
| Zero, WebSocket compression on | 494 (569) | 296 (367) | 32 (89) | 33% | 31 | 3772 | 3686 | 671 | 442 | 1751 |
| Zero eager, WebSocket compression on | 32 (1985) | 37 (52) | 24 (65) | 96% | 31 | 3829 | 3685 | 862 | 2604 | 4388 |
