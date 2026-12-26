/* ==========================================================================
 * 题有据 · 内置开源白板（js-draw MIT）与右侧克制型伴学 Agent 控制器
 * ========================================================================== */
// Ink engine loaded from /whiteboard-ink-engine.js (single source of truth)

(() => {
  'use strict';

  const wbPerf = window.WhiteboardPerf
    ? window.WhiteboardPerf.createPerfTracker({
        perfEnabled: new URLSearchParams(window.location.search).get('perf') === '1',
      })
    : {
        mark() {},
        resetForSwitch() {},
        report() { return { marks: {}, durations: {}, editorMounts: 0, editorReuses: 0, overBudget: [] }; },
        flushConsoleLog() {},
        recordEditorMount() {},
        recordEditorReuse() {},
        recordBackgroundSave() {},
        setCacheHit() {},
        setHydrateMode() {},
        setStrokeCount() {},
      };
  wbPerf.mark('wb:boot:start');
  window.__wbPerf = () => wbPerf.report();
  const boardCache = window.WhiteboardPerf ? window.WhiteboardPerf.createBoardCache() : null;
  const scheduleIdleTask = window.WhiteboardPerf
    ? window.WhiteboardPerf.scheduleIdleTask
    : (fn) => { const t = setTimeout(fn, 48); return () => clearTimeout(t); };

  const STORAGE_KEYS = {
    companionMode: 'tiyouju_wb_companion_mode_v1',
    companionWidth: 'tiyouju_wb_companion_width_v1',
    companionOpen: 'tiyouju_wb_companion_open_v1',
    palmReject: 'tiyouju_wb_palm_reject_v1',
    paperStyle: 'tiyouju_wb_paper_style_v1',
    penConfigs: 'tiyouju_wb_pen_configs_v2',
    laserConfig: 'tiyouju_wb_laser_config_v1',
    holdDelayMs: 'tiyouju_wb_hold_delay_ms_v1',
    pressureCurve: 'tiyouju_wb_pressure_curve_v1',
    velocityPressure: 'tiyouju_wb_velocity_pressure_v1',
    stylusLowLatencyMigrated: 'tiyouju_wb_stylus_low_latency_v1',
    cardFigureWidth: 'tiyouju_wb_card_figure_width_v1',
    activePenTool: 'tiyouju_wb_active_pen_v1',
    gridSnap: 'tiyouju_wb_grid_snap_v1',
  };

  const CARD_LABEL_PREFIX = 'tiyouju-question-card';
  const CARD_FIGURE_WIDTH_MIN = 140;
  const CARD_FIGURE_WIDTH_MAX = 780;
  const CARD_FIGURE_WIDTH_DEFAULT = 280;
  const CARD_FIGURE_ROW_MAX = 340;
  const CARD_IMAGE_ONLY_WIDTH_MIN = 220;
  const CARD_IMAGE_ONLY_WIDTH_MAX = 960;
  const CARD_IMAGE_ONLY_WIDTH_DEFAULT = 560;

  /* __PRESET_AVATAR_FALLBACK_START__ */
  const PRESET_AVATAR_FALLBACK_DATA = {
    gentle: "data:image/webp;base64,UklGRjYsAABXRUJQVlA4ICosAADQkACdASoAAQABPkkgjUSioiEVKqXcKASEs4NHqlUD4Vlqx+wbGQFnaB9OH976eXpe8xvm2+nL+vb8p6AHnQesz/cbYM008J/Jt8h/f/3b9g/Mv6f/Y+Yv8t/D/8H/Ge1H/E7/eAL7Z9QWAv6DoC+wHgH/83o/+k/4f/q+4D/Nv6h/tPX3/k+IF97/4v7a/AR/Qf7r/wv8Z+Z3yW/9/+h9GH03/6v9F8Cn88/tX/V/v/tjf//3T/uT///dC/bhBDj+C/pj88gNkpz4TvT2yeUGxDGJK5cC3Te4Rvyxv///+Av6LNXUC2kekUrVoqwP0xXu5A+211jTE7eYaNrldc+rszWJ/eRrXt2L0+zNEHcXeCU4X3joCOLYbveYWUdJHstLSCCvEvjf7X3t8aEhB4ZXmCIgKzv1i7bqpiWJoDLwgcA7q50gTAl3mhTV7Knqm1ACmD5d5WzNVPVJvMvEz0iWnwIKppUaocs8FwisY8LdWtWFFBvv6yW+fdsLY74YzFME8/qArup2GDKlFHQFmZxP6MwVSmjdn8OBV45ReGQaFtS3igmXvnmz2LS2gOiJExSUJ7oWd8DP+4ldoFdZIH2628JtexcOlGQNbgbuZJhB40Gdh6lmCV5YbPWkYnnEmivf/4Y36g8QtOhiEUaiOT7SmRL2CggKRFPbGTbVrU98FaNEbzff9+kgr4P24rZ2iyILOKiDLRw1g7eBmhjpJLIG6yyN5qwmopNfE2+6ZnpmE+85MvQix9iecwDNhgdP9mBVY2PjUCpEl4n021PpuwtPIdPfF84KBSU0TlAApKN84Wzg6quQ1gHqo0jtVnmUFVMzkkwnr52nKY/2K9OYX3V1Lq7yCo1W6OQF8cRX5sTbfbSgsjt7xLVXo6A9ObY1FkzXtYZgT4KdDLCglzxPM75dOnpnV+9eRyQEDpGWdzubLYviVDbFCx25YIKxLSRgrWqS8HfwrMLW5J3hruMrlr+Y3FPIbTY2iKBIjLLLFkh1VnODh9BpjzZQ7QM4dQn8H5MLPU4rdUjs8f/YhVszgxPQO568SLyJO7tz28tx8SihVJaLHzoB/9MNSeGQC5U0ABWVw1kGp7sSW0RiLBaRZDrNq0eLQG5hSrxkSnoEoEEv6ANqjae0wXzYev1c546lEZypLDOLRLs2JRIPnZirpWblIamJxzpLH5U0w7NsGNSGYIK1dAtDRQsgBndFehNIe83xT2XeOVdmQDzj05KEKZCK0mcjAqZyvw3gCc8kyP6CgluQgT23fWeYWtjgAWvwFj06MtIswLazpth7SlkfT4S8xE75w6OSDm3k7NRypKhlYJVEqkXU0wapx6CZnC4kvtyMCxp6AL+liEZae3G7JH2zkvwahs/tLAcgB4NjtidxMZKv6viL+HRB97lp0Io6B0TVLWBSkyBKfGsdAGqJ2Mwu7r8vFG+qD7ZgTXCjwczsBDe8wbSwBm0CFBXJ24qoBnbrdIALukcGwh6N/u+hEedUlubGfJhoxKbNs5R76RLM+XNDHqjZfNNOpD8ff11BJsSNeHdnd/SbqK3RWkhQ1eAA/v3Bdb1nyn2qG66N444BmD2qQmLgQ8XQBJcwiQG9pc5dr+IOOQj/2WgnIbJR4w0x/5a8X+TyKJFTGx5cTzDMjWl4lofjPQQKofe17Wjtd2VrqgqiCnuCZ+s0L7H8XGfGZ7fYxUDqeh5w+dgrET5/SHwhrJ+3VS/H7Wcop6rxUbe8PxFT/0otVfwAAKtyDAaP+k7pNf3OynWDMcUL56PuqHqMZ64RTA5jC7aPuJtn4FFF9blziDintFVjlfbtaIBiv6nTI0tXchlp2vy6E2CqOGXRLajEUbbFgUM6GfqYBncUXLzvVFjdWMdBA3O6PvdLqgM/+h7l0wku/wdGlKEiE8ooV65o1OWkWDCE7l0IY/IyTwgBxHK4EpAXmSOtSdGBnZXF9IYyMpF1nPhwILvjwgUi2zt2canINIva+oEAmPnXx4IWPJprpJKefFo6ml3Jtt9HijiBlY9V9S8nwXU8hde6YIE5jxZV2G/hVtfvtVDvAcvP9wmHKlWlwUQ8UV1GxndPAaFTcC+Qgkob2qp31tnhzu0tpbY+4kv8hI3zSjEdZDEn1oExXXThZ3eT7m0e1+71Ek91BLFU+p3eBw369OuTEDGoNSQZURBuyUUwEeESQ+MoeDa6TlMVK5iGNMAaJ1VSRlINqSqms7U/VGWIcIcz1PkTzd1akKDKt4bBHd5+ij+ua/9gZsjMrfYfp3t8TGpfJXBvghyIEVYQAB9d3Jyo0KiMUx7KQGSmJVlhMxjcPAqxXY4gQq4iHaySE6EL764CtJ5RoU2SgXxQykeWzI444LTKvE/sXjX24NboNtUSglwijEMcK2kivmEThl3V2k9MKpMZDz2ppdGw1YeqjgR0hm7+3yd8DmUGvfWnFBHWl6PUcY8wseLT4qs6Ft+cD0AOe+DPUDkHyLZQwUWGxxMh0KtGj36kXLOn1f7rK2So4j3VLpi3V4zyWolS1lcDgPO9kpukkFAYUC49Xe4ZHbjtoW0O0la96mrWdwxuLgD9WasXhtue0oU41GmZON89txIv/PUDLX/6WSA/eGU+EuKD82ql2ILlE+QDg6MOYsD5E3iaj5NBkayV0ZmuqIVpPYDBos3NYZBZH1drzrEausMxro5F5wfb9Wemcl5lb5Z0r5Ou3L3fK1l8nf/Ia7MS4pq1N2txUErazLns88fGcmahs45AG4/8widvQBW1I6PuexQk6xWFCuvSQDIn9FbeOxi9YoRCaVSJuWWRz9jB1i10Z8subiXbrnqaYmaNEcnBnn8RAR80KaLKfd79N1K96yL5/G10jA0kLev1NcScCUplwBAxHy3wUFg0qRtNZWsFiE8v8rP6dalbBIXe3vXiBhMmh6qsYHRkUBL+uSRclgwXwaSU/wV+fkPpJwFAxTy6/6JoxlmvQRAKpRDzMgVzhCbiqZLnx58f7riYaMzU1g+7f7mkmaUsIe1qbIwF8NH5nZHFtYqW1J95sv0MBrN+BrRUeqm1VM6pIibHaYhqLgKhizWKXwGx2935gEeViGJPF3/z1y02+s9/Wnd5CDlUHKL2x/yZD1e9nEv7kI3LS/u+KzhUMVtz4mLmcYLyi/6cHPEK11QtqiDD0D2adbnISOkHETIoH0QYU8HPYJjL9hQpCiuI296xJg1uV8/SzxEfpHkK4qd7qj0BdJTXqX/oagNy7hZwejT/wDyQa+QGt3Y9OGubdwoqjq2ZG7OhnVFBL/h08xR5KVftd0l0f96I8pupwa4HKpV1vMdBkquynHYDzfoCuwtmXgRIFfZ16r+AZZQf1U/n8b63m0aF53yGg6HqV7a74NV3AkRjTCiM5wUp9fJf+RdKBGk68TWhfJgEGqaQgstSX3FpoFkSD2iqKz6fMWlEEgJdPKCQyAfFP60XRCYPnp284OxGdn0UxYoms2rFj7aIhst0KZvMAwWvUeAHiLo61YyfpRlFYYVhRCrPRQFPXKadcYEhvY9MbRQPkMKOzzOxhVqh0E5XUA9dJddch2FjAAq372ioTyM1Q3MaaiJeNGpqNVRpv4hVAhcAAHNlHP428yZK1jKtqEXHwrE8ACUxZ9UxzP6nKUMrdKAXvC2UrB1x89hyOiLb/R0tu5KI0JhHi6iVUq+7NyoOT0rzN20bwxeiXrsVIxV46AdPe3VPMfyrb4XY9NdCn9sFh5h5LK926QYEqlaNorHNwUOr9i4ljYlCr1a++PT+sGiCf5uP6Z90Eap8ybCpOeVrHEQMdofcxqNVUBFCYY/G4yDZooGJP4gznFmgc12jPLJKPN5qTC4OPBGMqXX+9+HCV+x6r/p3q4U0m8h3dna+OK0rTjjtNu6kD0+c5XCH2ZnolnPvvco+1gVkwxkfl7AzTV6EPAMrJ7GmYYAupKNhzd5+m0m2L9zcIdi2TtBa7IRoneIreMlip2reA+nwKKsBj0L+9qT/bO2P0KfW5wBbCYMENs5gBDapl5YmY1YdSuhhdY0oTL6nGQaXrQUgDyklHdKP12832xrpCV23+XTUbKJ1PdHxGy6WN3kEOjJv7F7y9QV+xli0hsGL6Vux74rJ2Va4TM94BcaM/I7mfL/CAbANzMcF9617wwqSYnfZBYjc5F0aRlu4CqocdlAR5nMJipHMvHCHBpJ7zPOoKSQgO9WqqUgkQIWt4E2sJ3wUNFdmmPE+0hfnC/z6spftXV1261bUTD6gqEXQ+rELvT3LI2f2AdMPLfMYNZpKy0xbrN5h7uUtnwm5tQmIUf60d1fttacUal0TL52AIGe2whszeqfPQe8g4Q0bKiQS00ZL2sO6cqONdKAN9Pzf8LI1PZ+AeVTC8UDzffkM7YAgU50xUJyOkgGwU/qojwORbl7UEedTYFbOMg3TWOXV+a38OkD+tfuwhoGX0x1Tusmd1WoSPoTRCe6ZbST79hemCFJ7WjXqoA+EJ458xXDOaqR6a6cwjvOTrboi1nlXJO29cq4RlkhwlF9lVIleoIFeKkk2q+Q6wlpQ8rBWY2EnFAAjt4LfsmZdjMAQEfelTJcg0bHH6RBHRileRZrevK7fNsij+PdeRF0eic+K77jQcq/VWUVI9W5F26NQB0BXIGnht2bWjFDJyLNzY76CgGFd9QVJUVnihMg2EQ0FpgVNOi9iYSMB8sgccadIekXZoAv/Ebf8s7z65kVTlo49tNWQQfs32dqqgcWcemoW11/uMTWs4Cw8xtKejrQRLvXkJ7EmoWjZEa8Zssxu6UvatPfOEbRHvcNVFLF9g0Y7RAhU6x0OCLUpdLoOQ3c3271ylwbje9jN5F/CMdRcr93vQXm59wEVeYwAT0v6nVqeU7/zsvmzhh2zS92PAY3Sh2OKc24K5fgWzDt4+q09MG21cbDQyQ4iYxN3IWg/ciDHBEdQYCBZusFE0R55T7TU+r7LANkeXvY35cun/T2krscREXTFcXYtaKP3Cza9NIJ7gQZQOnWPfzoCxHl08FayNWF2En6V7yWEHkA6Y1SRcNTWQgiUB5Qfc30J6FFYY3TIdr+niuCofmKwIlxtw1qjbjYOo+dfI2F0Zt6twMeIgSJ9tU58wL2mFfV0h1awMugiVKVwdR1NXcTaREhtZMkIpozSPKwUlfnPnc+3zy9SOSLHoWDOyKpy8l4BwKfU2LRJudD+38MireiKDjzlEInrCFQg2AnZQ2QHOZTyNw0yMVdDF3xiVIEvqMp5F+3oVugoqwSrCRBn5AKer8WFmEYkYLEyB/3vbpiU1rZlRUsudVoJIxV6ro9uoYA1y3PjPnzF8SD4Jl7g9IL7KxIZxoJJFvQx2sKAHCJnUOCqVZgs6NsErdTGfNa6Q/wuygIz0+HOQqzkzg4Rq1gkG95REmwqM3mTfZL2KLG/BKiAmHGsWrrOBosPpOaoj++Yi4HH0A7n/UjKJZ2Ti7iLulSsFfp34sEJjH4k/2VY2b0aOnM/TV6IRNPp6RxPOasOB44JeK2j3z2/A1oiPpKBDykfQoyb0D5//O2jfqbsanyzd2T1/Ax/3X0TiMAwxLdR9gidJmCX2QIr5CYpkgNCa+VAdIFXryMQvydaAw9NIGFu0KO67Ps6nISy876AXQOwKLcJUgQm2T78eLioOEtQntK9i6kh2Nq7nVy+9MN5gXyZHLHLTWsD9GLFHjpmDCKP4QCZepeVxiR4IzhrB3uZyJ2Go2r3/lEawwELf4SCGZKIAR6m/9cDbatqXMSX4v5Rfhg1lKGC0jU5f4bvF8geKMx8WJBuaFtkCyqe2ClxyMXHVh3FjpzNBluZivzu0JKuWyIlUJNeVvOWS1TTLEN7TCI6OVMHNMP3MAOw3pc+JXGhcK1rnsVxzyufxHC5MPVBWmvAX9lLuBrH/uc193DvVsOMo6pMDNrNu0HYw3M+t0oxp5j2CcJyvKnOkIb81KGkXKQiadOoUGfDxEYk78diqIdlx0RuNeyL4gN/x790eEB9WPNA0/03gfPHlni1vOZ5tg3PN26WwdTGn/x7PFO+60uWvmVu6quOUd7XZVkTvixaZbXivaKlF/uxqIzohf4387rFhKnztBZKm73xa1yDnn5ZM5/ubiLHBkMiIDaiuyt3jcV8A2dPP4KbSWpwsyfVZ4t20JemVFmjqvWigu+qhq7/E0LTFnzI8R/Cc5E8dFWGd56T9417jqbWsXC3pCvF0tmr781KtNdSnSLmzH4Lw1bkPPK2yRwCca8/7hLxjP5q/qIgg0zQaocm046Tc40JdSwyER0w+9ksQdNy1Kl9OntaXalQc+9ZdfQCkv6NxCYeIPAYIze5rX7a7/xz6a6JCaE7uHODjVR3ZnTrvwx89TJyfX5POU98sw6XUrXhRg8Lgvwdh/hhGEiLvPZIpKgk14DST83J2Ofd5xErC3quXNaUnEqMKOBXxcJD0wPuqEMUH29X1MVpKTm0G232+d4GyZxZr1RlNyRKWEzW8z4gtfd+QVU2gz2fy9x23fqQSyQWzwcnFRly4xg+4dawjH16J1EgTKkaddzhy/FA/HvjrCSR4WeV4yqqsKGs8mN1by+YnjVnyH0ujeXTCQnxYImt4OnIjYKFjRYnyaCYV+E4rrZKO8a7uc5MG9Y6dTUZsOjLwg4sIAZEEZ7hZFRX7OPiicZD9t1WOFlksY0n1VRBv9NPXoaWRF2k1xMpSWrSz/xN/5jgVhmcMUTxRrHtOk4HwdgttC9MvhBw75M+krMcCBEPPz3dQxQHi45eCZSaTQ2PpkO2PIcuQR9gBNPZyQdb8HaHG69drerIbr1M72z0Wj6BW5ldCRdt5IC1rWaZb0oSnKWrmW2caP681un6F/ymV9XeAqFSnmKpnY+5+ltBAGqu0/fL4u2WuXwCRwSO4N2fyhxrHNQqBnRKD6G321UudBrAdenSv2AS4iBHnKZg8bkazbcM7bEuQwtcbRfvbJeuCW9qylEIIZCG65SBWLQX5/4VjntQ1R/Ie8fQugIJWPaTOkbC8IfbLRst9NbWSdEI3WBq2d0+uX0F/kzzRM8GY1f0T4rzqFoyTENjnQ8Ef4fMQmHVN5zz8JIUHmOdfO01/AMVrFDK2x6SWZS7cTmcATzRiw6PayZlO+8XXyzhcBOen7YzAv2fnJ2S1Bgy9LdBRjNc70AO2C040Fwl3rmEFtEMZOeQi5vB3PEd8nP+bW75idVGbuOXEFc9tq3xAMx01o5MXToCob2y3gKbk1LKmoP1q8eN5VuCPOixD43PeYzkwclSEn+phcpBPILiNdmW/dOUZpKrAjQ5G2G/26HhpGjacFOeZDCh4jD3Juz01/vNqKwv7kq7ow+wJda5udX5R9xtrD4KG0PhLzzWPIFEH3BCzYnC9UK1tXQzOqqATLIpZUgV0FV4AUfTRj8fd/HHIF940D7mmL+B9Ubb4wkzRYbVfTgx1NRjEbi7EVXVRewBafdDgYFbJv4BILBRhnvvhIGFAzVcW3Z8yd4snwpo4Q70Vs1gdMwRv6P31ekW6EyD2e4wV0+US0vfDSs57yvKD8AZKZZ35cHIj103zfeYoPyWAEULwsy4322j4Q3nvxpDSYiO2oF7WMW/Xw312PlElf4y3VWy48a1xJNmplcJVYAd877byKrDZxU2aKj3M14+ERyZg2ahhgbsaSOW1YfXxK4IrBgTtmHLinXhDh0Jc777NArQuIOp8M/8DfDWsPcwkhMfIhxUgyT8VT3pynZTt8urYbTTZWLJSNxHaQ4gpxD4kn0L83is9xp44AvLtFAgHHPBbaKrQDSAjxjKRh5w8mjkDKlUJc8osndsfGpucaZJctd+tX9lUuntrBArZyBWZiK183tV3xFM95uuu5UbzmEJ/e0RIC1jaNZJnnnPgcmcz3kRWIJuhP9ESYXmI1Fs9MJ4PEgKAhpBGA3sLW+txKPLHhmhYO24HE3sbmOu3D+/Rrp2R+PU91EMzU2fZzRHjVpxCvAwkLYo//Ntv4go8j6JzFZUZZHm1glFwZbxYtwycYZuzkjCGk9McpI9+kl3gHM5a8cdafKAk+Tz6aG2YdAYVRMJifa+mZIUOq12O0DmegOWny24ff5vycbj4l5rUC5GEQtu3P0mCyt1Bm8Lf26RwRnXtk/C9G3+zLpnSl4iKpC+Opa5tp3lK8KG6/Juv5mNJKbvi4MgHdJUmRl1/T+blslW3DuCnem+8cygFhIAm5JJPuDafrClnsx3AlCvo628J9M9ki9DujCrK7+VKLDEFrvg760I2d99xCftljBlIzBi+1/Q3dV6w8eUzD3pWlLedojYmhwHJ1oii+mqjfpAkQJDDrT4tLVBucAlzDXXzwxu7oHLtUA+U+4UyxyK88u8Dgo2rdKNReZ1rr6NL+m5g9WxFkROvpQM5cYlTfd+kmO46BfW9Pb57wmW79k0sJpFrtYZzSibXagb1nCmwHEU7PamJb/lnqFrQ7yxsvTVVTzdv3MPo9aZjZ7nUW8VVeiwMiPZq0G0qQW6fxyxUqygcf34XEfwIxMfzpPmiDp78DPkAGJVaOKgXQ0t/4WCgnykNkF10XcJ1AGGBlXOGTT62aRH86X58f3sLUxLPaKAla00OHt85sq1mZKXUgze10yPpKo/CtJ8btgciTdAD7Iup5mPeO54Cx34qEy6lAtulQb3rCwrgXrlpuUB0n6wB2UWcpQv+kGM8M0M09g8IsrvhNzhbmsbPgHuYuGmmKncH/3krimqQcu66w+hMuJI3aKP4R17qiHkOZzU9ZkJ+y0A+pbxa1PhdwufG8WnYljP8oRdY1jEfEkUhOxqX9rmQvwRyR/HnmRuj/ickJn3XyE+XO2XlvaFhacfOr+/EGHHTu4VgBB8pNhnFAEnPqP/TQ59CoVJ+Z0eR7vcbVnxofmedabdzD1Zndluzv7kt+EGs+vijOs2m0JzZP2WrVdtAA+zdCsj/sXug2vnPd2yWuuXA1MkZ6LtfjzLzzwXZQl/G9t1bcFg+D2IjFV5rmWoGHXWUWTq6xSmnqqgs9vK/uDMYMHJGx1N68pHM/HFznfxPt1EhE8+tIZ1iLcB9jQXe3M+ZziseuITcdiPkSHQa99ZtqqX0o/Dkb7DuvtLtKiR0d5ub1QKXH1v+O0B4v23otWqJBeXLi/tNJ3Z4CN4e6k/Y1G965o4pUX4mY1vAmPc4DH03WvdN4x4xD8PmdLFlEVFgKpZ0skvgyYUEwbohda5RIW4ImYJ2WP9gQRY1+HEyTblaap+3omPao5o/1636xk1AIKDv6mhumKDadMiGFR66Zs0tISvLdK77O8MdrkgZPr0a7YjugrHcxEju85uGnWrZ9ea2gKupm89ZVLsnEKULQHZVlMC5hUgEDUvoqufQN+zs1yMeBNjp+M7vH0nCElzzZBRJT06F4w/7y+V9KoxltFhnUHS8bhWz7IRNy7D2jLhqXXTC4ld+wBpqh/GmocdcsfcXk33TR34g1jnl54EpcPs62BBokyj8Lr6/mI4k1/EfNe7FLAvvczTzl2VkeafHc10MEWttjlxP5dXIGheIOSUTD0DY++u62MX2f9itW7vsFMEUruQmeox15VGSOT4MulqJG5LUZP/2+Cqbsw0w97IsbD+nP/7vf7LJ7Yys7NW+2vUGuWJN67IwUa/rfZhxuhb8O5ovCOaAgTq2/obmxOZLCvPLPA2Q4tg9EOQlu5qaaa9NLJCvBLwcNxxZKABzArcxbdXNBiGXTVAly4QqaH904koNzzRtHRZDpCj4PG/qpDOoAthHvTTkeAjWr1Ieh9Nx1FI1botLyVPMSjI0OJrRbKYz+t7+bzgYV99dhFtr13iUcBZhKguU5PI47M92fy6TK7NOuNH+KwCwHQLV4nmwqOWw8aYRL62LLQq1buGxcyCGCVcdCxegsrJhRvmJpXdQd7d0TXYCu1tHmn3WF+eQNXJ6vhrLvxZc3f4NbP3p8gvhNxNxVACcV1XO+j77K1/PwKdAI/69xckwI/OzC8F2X+rdfjMxquk4oO7ohoS+X3irpIyGNxu1F/vG3W6T3VMoQt8WDPX557t5qIza8HdPQblnlcWvlh945Dvn1KUsm7blGd7CUmRO3W+pjT7iNbLmpFw+R2c95yHXFF3WG9iNAn+AqwoXAxY7LvzC9ViKOqFvwldjWHV/3oJPv9dftJnYFFg2B5P3MkwZIk/EMzIGsDa5H31TlYmTxpNZdG1bVYRuM4+T0Cnn+Sq54AIfovpeLHtkDrh3bld9PRTdYa8xlPHlFMqsMre5B+DoyDdpmrwctPLxOHFiMq3p98ongEJ+nlzveSGFnEL8Mvqb4sC9w6E5UgMUSL5jqNW9ak2a6ZEcrJTZxVMRXr7GEqXmZghyf1mNJd026YRnYVACY6lmHbgZPkMbhBbm+7wH0CfaUUzWTwe8X9tuv9UGP3pCG3Lyqk9eOuFMdBi+dvt2ELCWsHebNt8XzSZT7tdvSPO4NkcOnlwhfCZ2eT6T31M5tr6UpYEkRU1ELcbtjDDSc694gPSEbFtanTpGT3d3f37BTNjSHQcefl8Rs4yHrnHB6XW5a7OHFnSJCV/C2p55y9KWxBdLNJOSXKqZl76jla/FZn8g2ad2rG1T2SOJDPor1S2MKn++FmOb6JprX18boekdKNo0rcZ0w5dBuaspLPIeu8oViUC/XCL6nd8MHsUW3x6F7gBBN0VB2VVQRQzNrnm7KkH91CZizuD6kuHgQGFmzYGRPZmBg/8ruhXGJqfznsxOuEnaePrRvC9s9NO5ygbF+n6BPe3qqIhm+IWGOlITQOV8cYUznUXzsx3V9eRs9z1Tyf78ezVPYb2yg3UhhT0QOXItI54sMfEUJfqQeCDDbKB87rCjF6/3Xs/O4kf3xH/I4by94odBNi2s1b26Y3BJcha16FMo0SqP5K1L4QY2jmbRXnZ+GpfCtq7izs50Ozuaen1RdIQMMQotB93yl+cWx36rQBJR4Ly9cbga+VwR+ZsPkN59vcDE2FV8dLhHyUIrL01qVZMe2LydcYt91fAsnFNJ4oFP8GC/RxXiTWBFNUaVMu4rA0PoLU+PaVfNsH5Tx3oMJz2uV4N3GnmOkJlAvLYgq3fd8miRJnkqiOgvgep2JwT50hLgMlNmvpH+1q/ihllo8PlHVrRENTD0ey5mbtUZAnhyc8SPMmuG46C/7srlZu/EdAH43R8PIkMfsiWh3PElQ+AYDlZuns8kZiuu284Ad2ZCvCJmQTgHObbHK0QZqBEsbo5kDOdhftGqKB1UIJQqwxOSBaL3UZgwzLN0HGG+UairViwIXWF03HAn8Y/mg9Kv+xjuMmXWVpjSTM80AJZBix559LepQiL07JJ2avRQdD6CZk2pu8763xkIGK2vV2j4uzdy0J9Ja6+doeiarJ4MaYdzHM5jvlyo3mH74toLsEoFqilwZxOzFjAr6sKOCP5j04/rPm3Wq51mC2gt6crSWLapnE8AhRy0RBLVFqph5Kix/0zvcuir2gd7dGD6RTcH080NaoTavBxeMwOtAqIaBUu++wIw+zvW+bRg8ysGjTNb8Zb6nI+KcLmXFAfoGa2PriQR9L33w+q8iI4/T2Ruyh2gp/h/uW+PRNIBwu4sssI3sY7JvomkXB3OerC7QC9+tlFaA979pZuKwq5ivUfImVGl7OaNEPmtjlIGrKuYO21x3Ri8tXSSE0x3nR8Gf7KR1wshPsLYkeDJ+qajdknK2YJj/qbOKhrHqTTO8xH0iwKIos3VE+4KfowFWrDEu8wiRWFoFxxTuAlcmtrLJqtF+KaCk9/FiJmYzE8s6MGRjtPIsK5EX/Wut8AXLJaXr1RgGP+yM9ixbSdAYK/tIQqr0YUkTQxVBIx2uhMRGgHgRSFqsEwJZx3r+aMseLo5AzwPbfeJAMV33DR4lcPeGHhV0C2aqauFLYpIgbg3VzeOhv84RSa5+Fwih4j5ILGW51dffZKhWZr3OlGly8d4Av+zSO3rS+Se6fZ3ml1YvAITzHIw0WeYjSWNSYxKu+UVbproatXAmJ2VfklYzdcMoylHhEaQfjO9v6H5piGXRpr+oOpIKEUrmysgcHSwpB5eDea9Yjhjsk3tcQelnxd4z6s6c+e/+qVUGNdc/tqU+1aAaz5TRgejYvq8Bxyv3IxSzp+4jNlknAGa5BUGqbZK/FvNJoAMr9kulUESsCNnrT6WyiFJvyfHV3eupWbrRJnTa6v8XRCu/H5Yr3y6uFdrEEpcD0MhDOVRRf9Q0WvhCztdSGoWaYiMOHvr7L1wkaTimovMgPyDgwb4bWpiiEKeDFdN8R8sOSgesssj+4w+D4Lt9oAL2YaBo6ymUcxqmLGEyz6w4FysvFUgdfJ6ZTVtXb2dOHbhji7C6UJ4esriGBXr8leAZLrG+m1Yu4L/1tI6WCTJoATKNXv/TU4oGqYrpU5XfGUcE8bs8+DByvufUPeMj/IIX1LNbRyvO9EsjD+KX222RGpiP1CvP3DJRCnyBHen6tI1Vy9JM2DQjuoRDjoU8+euhH9Bm78TpT6e10+aZ7mdWsb4gW+jIDpEphjk9u+kb5SWVo0kfr51K6Fg5EwOgjbjigEKHfAMmTEHV3K01iv85uKWdlMHheBWoNwv5pCOnDWmOX0KN36zVMCXAgCT1CHKJz4yhFZYTeg0WUxmvBlcvB3FrRHBj8V13wgy4jawet+8ok6Iisk+I49z2BgmfRSBiftGf+xnO5RgAj2dRfv7k2IjRlZdMzXQ7CRX0lLY5KjRBWx0SP8CtvRfwOLWzLtZ7dj9ypvrYDnELpn2gXYYoYrWyozEl3cP9bxjjh3jgsPpZ/FH7coSMQm7SoMKBfGUd8ke53l9oHXinh7sjYvJ4UylfDiHZ8gm47kcIHqCQ0rvrYUQPPl1ed+nIIp27ZL/mAMqLFqTRDD7qRMBuVHThIRSIXn8xRZfSgOyqg1uUU0V9pf3d+JVzIss7mjTkRLHoLYtJTFbzOHDzi1fWUt6Mvrq5ADNnxU0NXbsVBSoVNmxlFhnE8/UymZKcQ27EJcJ+xmZxqoY4pEa24PRS1P/0+JttahYQKn4xU00HcHOV4Jwsz3Yx7SrUpBtmLFxt3MKRHE8UPNsBK8AtQg9+/4ZIhusLRhE0vdsbGDi1CRaE1Z9cL2pq3s+3DngR4deZe/q37S6k68yUYbJQ5bkz5+5H9oVXXjH0SG1L7GkWT1TWhJS+h8s2NLbP8iysZsVhk5YJax8WhvqUspjMZKp0QPL8W5dwiYbsn3tHqa4AeJnTq3gsHjqExzIf8nGBjtt6hj7sIBE7uwP+SG+2ZdOrH7ErgqAE/O/fLML+Bpy8jGtsLKOgzZVBbL9uZMzzwRg24pXFZsAQvkXr17k3IUuJr3ayU+mjGME3g51vwthyTM4F3J94Cw8+RRdJXwqGKF+bgWpJAGMeiv5VmYsZd+qfxFBRlgs5rbU9miT1ngyFe16fQ1F2SdfZKCTLtPHfGgZS5IxFzcihnDKk0FJZDQAOPSK6NwPd7uhqlumalxWaY459M3ubuMQ24qoQeuj/8/nDonMFXm8wIWyJHNdnUk6LBuq362sPnlmqhxWa1dkEHlXBOyuRDVtZhf06KW+dlPJK9cpMqF/ezdRomD6BTBA2oy0S20JqO/OLVo5pstbOXDhLjK8agO4get/GBOJXRyzX1eP8jLhsK2hTKTKr6maAt9qmWQ0kFu1El5IG9eafet+Yk1mDSjk2XKnCbkepUagm1u9lI+c0wxl+4PeVYcBqHisSWCvkzZM3g5cipYv2kqB8h7OHH3tZf6X44WccYlHKqjq9ZUkS8ws73RsZTq1UbE8iGUK5Yocyd1ccMqRtXD30yzRntEusZQhWypQKbuVDjgaIybchQVfF8X5gXZfA/t3sO2Ta/VQj87Ql4z3RaKwUJAAuvfSyUYrEk674vIl/Y3nzBjLrxag4yaO+8b5PnLxoWNovzdRySm9q1FZAG9ZTsNcz54GkHfsTfwZxb3k3c9pzqq8axVadWOGM/MBH9s8mp2hcrY4JOl3UInz1eAG+/t7rZRI+7Icfq7/O7AOsJrf2Vk1ZdbddEeuBjvNqU6NygfgCjYZ+Ia4pTmxha7ZreLLaDFfvTn1PYYOE6LSWO6vwcmb5+BmT5qdvPmXy37FdMbGSnAOB6/dBeRLcB8QarpaRVMoLBrHN2vTSO300GcFyVGnCC0MGjhx6Xf3WDn6q1CvwjPylki2EuOLHwobhua/RsfHrV5yKjo0+pdbcXBUBJXgIyPHVrvyJ6QXVrsYEwDOwknKrS300hnCp3j17kW1gdEl6STLmz88fPLguf+y9KCqMhSOqo8aVrS93ctLzxlgdhQcG4+XwmFKhAGWkzOOWiHR2Ihy266CBClIlHKXEWdfAeis8DZJ54vMk/bjv/0A7yCTFeuH1g0wwc4r4Zkh6hvj2+wK75fM5sgWyBykaXCGuwrh2oh6O8HzSZPIdpXDTlUxBtqG7uGlw+NaLnPrXDVPXk0z5umQ5h1xjIoBohTpjSw+WldV4aXRUVv5elvonEvPpx/643ubmiDIPaxoBfxKh9LkMTrcFzU4F/RXTyfxOx4GwVvYC4I3XTR9+aRtIoVyuawTgCNb/e4yIGM1q8/RjKNyx3mAmBeFgEmxbiCTgf08mjzFXDQd+YwWbBiPwyZDVUlUARVgquNka1xWtO+OSgzO9tABIuIR4bm4larOTk8aoxM2Jn0Nxdu1UWAZE1FYhxvO7odiG4rTKeWUzbFHiW1ZI6b7PwZK2M+I6LTEwvYlnBqbXAk/SfGDGevPuPnu8PfHFqfGWWqDUqUqS16BPI32Q+u9BgMbMYlUhHW0KkPrpjNa5NQLfJiWncr48k8gGBN18IK5FLSwDsAkP7Ow3Qkgn0/IsZeiQDytLUk6BjJAmkbs7Y/VaVlWgTLI4onyqJoCki5uSY+r3LVVeV0mmAB76tuPWE8B7jNr9a93tWXPwFE7lwG4bNfbRQ2sg4exeFkp1V+3N5TjwNtpnyvjLwMtIEq9qwtMEv+E4YTsoFcIldwzEKiowHabcILcWhMmSS0rNjBHSMaVxK/55g4ki/X5BN3YLI72K2TuPjt7pAo4CdcUGXgCEXpSpecAR8QQr17t0ibfkJUvI9TJM8HZLpaggAAAA==",
  };
  /* __PRESET_AVATAR_FALLBACK_END__ */

  const TEACHER_COPY = {
    label: '随堂老师',
    calmTitle: '先按你的思路写',
    calmAuto: '有疑问时，可以圈出这一步问我。',
    calmManual: '需要核对时，点「看一眼画布」或直接提问。',
  };

  const INK_SWATCHES = [
    { hex: '#1c242b', name: '墨黑' },
    { hex: '#475569', name: '石墨' },
    { hex: '#c93b2b', name: '朱砂' },
    { hex: '#2255cc', name: '钴蓝' },
    { hex: '#157a5e', name: '松翠' },
    { hex: '#c57614', name: '琥珀' },
    { hex: '#6d3ec4', name: '紫檀' },
  ];

  const HIGHLIGHT_SWATCHES = [
    { hex: '#eab308', name: '明黄' },
    { hex: '#10b981', name: '青绿' },
    { hex: '#38bdf8', name: '天蓝' },
    { hex: '#fb7185', name: '珊瑚' },
    { hex: '#a78bfa', name: '淡紫' },
    { hex: '#fb923c', name: '暖橙' },
    { hex: '#94a3b8', name: '浅灰' },
  ];

  const LASER_SWATCHES = [
    { hex: '#ef4444', name: '激光红' },
    { hex: '#f59e0b', name: '琥珀橙' },
    { hex: '#0ea5e9', name: '天青蓝' },
    { hex: '#10b981', name: '翡翠绿' },
  ];

  const PEN_DEFAULTS = [
    { color: '#1c242b', alpha: 1, thickness: 3.5, nib: 'fountain', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 2, medium: 3.5, large: 7 }, max: 24 },
    { color: '#c93b2b', alpha: 1, thickness: 2.6, nib: 'ballpoint', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
    { color: '#2255cc', alpha: 1, thickness: 2.6, nib: 'ballpoint', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
    { color: '#157a5e', alpha: 1, thickness: 2.8, nib: 'fountain', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.8, large: 5.5 }, max: 24 },
    { color: '#eab308', alpha: 0.36, thickness: 24, nib: 'highlighter', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: false, snapAnchors: false, pressure: false, isHighlighter: true, presets: { small: 14, medium: 24, large: 38 }, max: 52 },
  ];

  // #94: 固定画笔循环列表（仅含 5 支画笔 + 激光笔，绝不含橡皮/套索/抓手/插空/文字）
  const PEN_CYCLE_ORDER = Object.freeze(['pen-0', 'pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser']);
  const PEN_TOOL_META = Object.freeze({
    'pen-0': Object.freeze({ name: '墨黑钢笔', index: 1, total: 6 }),
    'pen-1': Object.freeze({ name: '朱红批注笔', index: 2, total: 6 }),
    'pen-2': Object.freeze({ name: '钴蓝辅助笔', index: 3, total: 6 }),
    'pen-3': Object.freeze({ name: '松翠思路笔', index: 4, total: 6 }),
    'pen-4': Object.freeze({ name: '荧光笔', index: 5, total: 6 }),
    laser: Object.freeze({ name: '激光笔', index: 6, total: 6 }),
  });

  function isPenCycleTool(toolKey) {
    return PEN_CYCLE_ORDER.includes(String(toolKey || ''));
  }

  function computeNextPenTool({ activeTool, lastPenTool = 'pen-0', direction = 1, pendingTool = null } = {}) {
    const step = direction < 0 ? -1 : 1;
    const len = PEN_CYCLE_ORDER.length;
    if (pendingTool && isPenCycleTool(pendingTool)) {
      const pendingIdx = PEN_CYCLE_ORDER.indexOf(pendingTool);
      return PEN_CYCLE_ORDER[(pendingIdx + step + len) % len];
    }
    if (!isPenCycleTool(activeTool)) {
      return isPenCycleTool(lastPenTool) ? lastPenTool : PEN_CYCLE_ORDER[0];
    }
    const idx = PEN_CYCLE_ORDER.indexOf(activeTool);
    return PEN_CYCLE_ORDER[(idx + step + len) % len];
  }

  function computeStrokeSampleStyle(cfg) {
    if (!cfg || typeof cfg !== 'object') {
      return { color: '#1c242b', heightPx: 2.5, widthPx: 16, opacity: 1, dashed: false, dashPx: 4, gapPx: 2.5, isHighlighter: false };
    }
    const isHighlighter = Boolean(cfg.isHighlighter);
    const thickness = Number(cfg.thickness) || (isHighlighter ? 24 : 3);
    const heightPx = isHighlighter
      ? Math.max(4.5, Math.min(7.5, 3.4 + thickness * 0.11))
      : Math.max(1.8, Math.min(6.2, 1.4 + thickness * 0.38));
    const widthPx = isHighlighter ? 18 : 16;
    const opacity = isHighlighter ? Math.max(0.42, Math.min(0.75, (Number(cfg.alpha) || 0.36) * 1.65)) : 1;
    const dashed = Boolean(cfg.dashed);
    const dashPx = Math.max(3, Math.min(6, Math.round((heightPx * 1.45) * 10) / 10));
    const gapPx = Math.max(2, Math.min(4.5, Math.round((heightPx * 0.95) * 10) / 10));
    return {
      color: cfg.color || '#1c242b',
      heightPx: Math.round(heightPx * 10) / 10,
      widthPx,
      opacity: Math.round(opacity * 100) / 100,
      dashed,
      dashPx,
      gapPx,
      isHighlighter,
    };
  }

  function computePenHudPosition({ pointerPos = null, stageWidth = 960, stageHeight = 640, hudWidth = 148, hudHeight = 32 } = {}) {
    const sw = Math.max(200, Number(stageWidth) || 960);
    const sh = Math.max(160, Number(stageHeight) || 640);
    const hw = Math.max(80, Number(hudWidth) || 148);
    const hh = Math.max(24, Number(hudHeight) || 32);
    const margin = 12;
    const topSafe = 62;
    let x;
    let y;
    if (pointerPos && Number.isFinite(pointerPos.x) && Number.isFinite(pointerPos.y)) {
      const rightX = pointerPos.x + 18;
      x = rightX + hw + margin <= sw ? rightX : pointerPos.x - hw - 14;
      y = pointerPos.y - Math.round(hh / 2);
    } else {
      x = Math.round((sw - hw) / 2);
      y = Math.max(topSafe + 12, Math.round(sh * 0.22));
    }
    x = Math.max(margin, Math.min(sw - hw - margin, Math.round(x)));
    y = Math.max(topSafe, Math.min(sh - hh - margin, Math.round(y)));
    return { x, y };
  }

  window.WhiteboardPenCycle = {
    PEN_CYCLE_ORDER,
    PEN_TOOL_META,
    isPenCycleTool,
    computeNextPenTool,
    computeStrokeSampleStyle,
    computePenHudPosition,
  };

  const state = {
    editor: null,
    inkCleanup: null,
    tools: {
      pens: [],
      eraser: null,
      select: null,
      text: null,
      pan: null,
    },
    activeTool: 'pen-0',
    lastPenTool: 'pen-0',
    isStrokeActive: false,
    pendingPenSwitch: null,
    lastPointerStagePos: null,
    penHudTimer: null,
    penHudHideTimer: null,
    openPopoverTool: null,
    penConfigs: PEN_DEFAULTS.map((cfg) => ({ ...cfg, presets: { ...cfg.presets } })),
    pressureCurve: 'standard',
    velocityPressure: false,
    stylusTelemetry: null,
    stylusUiUpdateAt: 0,
    laserConfig: { mode: 'trail', color: '#ef4444' },
    eraserConfig: { mode: 'full-stroke', thickness: 14 },
    selectConfig: { mode: 'lasso' },
    textConfig: { color: '#1e293b', size: 26 },
    // OneNote 级数学板书状态（激光笔 / 磁吸 / 直尺 / 垂直插空 / 遮罩帘 / 临时快捷键）
    holdDelayMs: 750,
    shapeAnchorMap: new Map(),
    snappedShapeMap: new Map(),
    lastSnappedEntry: null,
    lastFreehandStroke: null,
    snapPillAnchorCanvas: null,
    snapPillTimer: null,
    armedShapeMoveEntry: null,
    activeParamShapeEntry: null,
    paramHandleDrag: {
      active: false,
      entry: null,
      handleId: '',
      pointerId: null,
      previewShape: null,
      hint: '',
      degenerate: false,
      moved: false,
    },
    canvasClipboard: null,
    lastPointerCanvas: null,
    lastPenActivityAt: 0,
    inputMode: 'mouse',
    sharedNodes: new Map(),
    sharedNodeByEndpoint: new Map(),
    selectedSharedNodeId: null,
    splitIgnorePairs: new Map(),
    chatQuote: null,
    sliderPreviewRaf: 0,
    shapeDrag: {
      active: false,
      mode: null,
      entry: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      curCanvas: null,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: false,
      wasFromArmedMove: false,
    },
    suppressContextMenuUntil: 0,
    axesPrompt: {
      visible: false,
      arrowA: null,
      arrowB: null,
      pairKey: '',
      originCanvas: null,
      timer: null,
      checkTimer: null,
      hovering: false,
    },
    dismissedAxesPairs: new Set(),
    lastConsumedInkAt: 0,
    activeSnapRing: null,
    fxParticles: [],
    laserState: {
      rafId: 0,
      pointerDown: false,
      pointerId: null,
      hoverPt: null,
      trailPoints: [],
      lingerStrokes: [],
      activeLinger: null,
      spotlightRadius: 118,
    },
    ruler: {
      visible: false,
      cx: 480,
      cy: 320,
      angleDeg: 0,
      length: 480,
      height: 58,
      initialized: false,
    },
    curtain: {
      visible: false,
      side: 'bottom',
      ratio: 0.52,
    },
    spaceDrag: {
      active: false,
      pointerId: null,
      startScreenY: 0,
      curScreenY: 0,
      startCanvasY: 0,
      targets: [],
    },
    keyHold: {
      shift: false,
      alt: false,
      tempTool: null,
      prevTool: null,
      holdKey: null,
      holdStartedAt: 0,
      holdSwitched: false,
    },
    lassoBarVisible: false,
    questionQueue: [],
    questionIndex: 0,
    board: null,
    siblings: [],
    paperStyle: 'blank',
    gridSnap: false,
    palmReject: false,
    dirty: false,
    saving: false,
    archiveLastSnapshotAt: 0,
    lastArchiveSnapshotResult: null,
    saveTimer: null,
    suppressCommandEvents: false,
    companionPluginActive: false,
    companionOpen: false,
    companionApi: {
      api_ready: false,
      vision_ready: false,
      supports_images: false,
      stickers_enabled: false,
      reason: '',
      dual_mode: 'dual',
      fast_mode: 'auto',
      persona: 'custom',
      persona_label: TEACHER_COPY.label,
      custom_persona_name: '',
      custom_persona_prompt: '',
      fast_brain: { ready: false, model: '', provider: '', provider_label: '', mode_label: '' },
      deep_brain: { ready: false, model: '', provider: '', provider_label: '', source_label: '' },
    },
    companionBusy: false,
    companionBusyBrain: '',
    companionBusyIsAuto: false,
    companionSeq: 0,
    companionTurnId: 0,
    pendingUser: null,
    chatAttachment: null, // { dataUrl, teachSticker, isAnimated, name }
    fastAbortController: null,
    deepAbortController: null,
    deepStartedStrokeCount: 0,
    streamRafId: null,
    streamPendingTipId: '',
    prethinkTimer: null,
    prethinkAbortController: null,
    greetingTimer: null,
    greetedBoardIds: new Set(),
    lastGreetingAt: 0,
    lastUserActivityAt: 0,
    unansweredGreetingCount: 0,
    lastCompanionSpokenAt: 0,
    strokesAtLastCompanionTip: null,
    unansweredAutoTips: 0,
    prethinkAttempts: new Set(),
    tutorRoute: 'native',
    codexConnected: null,
    companionReviewRequested: false,
    companionRetry: null,
    lastSentStrokeSnapshot: null,
    memoryInteractionEpoch: 0,
    memoryDreamedEpoch: 0,
    activeThinkingCaption: '',
    activeStageLabel: '',
    waitingStartedAt: 0,
    brainSettings: null,
    brainEngines: [],
    intakeConfig: null,
    intakeEngines: [],
    intakeModels: {},
    brainFastEditing: false,
    brainSlowDirty: false,
    brainBusy: false,
    companionTips: [],
    spatialPins: [],
    questionCardElement: null,
    questionCardRegions: [],
    questionCardRegionsQuestionId: '',
    cardFigureWidth: CARD_FIGURE_WIDTH_DEFAULT,
    activeCardLayout: null,
    cardFigBarOpen: false,
    cardFigBarFigureIdx: 0,
    cardResizing: false,
    pendingCardFigureWidth: null,
    cardFigDrag: {
      active: false,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startFigW: CARD_FIGURE_WIDTH_DEFAULT,
      targetFigW: CARD_FIGURE_WIDTH_DEFAULT,
      startFigScreen: null,
      vpScale: 1,
      aspect: 1.5,
      isImageOnly: false,
      startLayoutMode: 'row',
      minW: CARD_FIGURE_WIDTH_MIN,
      maxW: CARD_FIGURE_WIDTH_MAX,
      moved: false,
    },
    activeImageOverlay: null, // { element, showPill, subtle, armedMove }
    imageDrag: {
      active: false,
      kind: null, // 'resize' | 'move'
      mode: null, // 'left' | 'right' | 'handle'
      handle: null, // 'nw' | 'ne' | 'sw' | 'se'
      element: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      origBBox: null,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: null,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    },
    suppressStrokeTelemetry: false,
    suppressPhotoOutsideClickUntil: 0,
    selectClickDown: null,
    gestureTracker: {
      pointerId: null,
      points: [],
      lastStroke: null,
      pendingTimer: null,
      lastTriggeredAt: 0,
      askChipEl: null,
      askChipTimer: null,
    },
    lastCheckedSnapshot: '',
    seenStrokeElements: new Set(),
    lastBatchStrokeElements: [],
    strokeMetaMap: new Map(),
    strokeSeq: 0,
    recentEraseTrail: [],
    lastStrokeKinematics: null,
    canvasHistoryFrames: [],
    historyFrameTimer: null,
    ephemeralCues: [],
    ephemeralCueTimer: null,
    quietNodText: '',
    quietNodUntil: 0,
    avatarMood: 'calm',
    avatarMoodUntil: 0,
    useInlinePresetAvatars: false,
    solutionRevealed: false,
    monitor: null,
    tickTimer: null,
    toastTimer: null,
    embeddedKatexCssPromise: null,
    autoPlaceToken: 0,
    autoPlaceSaveTimer: null,
    boardLoadToken: 0,
    lastStageWidth: 0,
    lastAutoScale: 1,
    resizingPanel: false,
    boardReadOnly: false,
  };

  function isLanDevice() {
    return Boolean(document.documentElement?.dataset?.qbLan === '1');
  }

  function isLanWriteEnabled() {
    return isLanDevice() && document.documentElement?.dataset?.qbLanWrite === '1';
  }

  function isCurrentBoardReadOnly() {
    if (!isLanDevice()) return false;
    if (!state.board) return !isLanWriteEnabled();
    if (state.board.lan_access && typeof state.board.lan_access.read_only === 'boolean') {
      return state.board.lan_access.read_only;
    }
    return !isLanWriteEnabled();
  }

  function syncLanReadOnlyUI() {
    const lan = isLanDevice();
    const canCreate = !lan || isLanWriteEnabled();
    const readOnly = isCurrentBoardReadOnly();
    state.boardReadOnly = readOnly;

    if (els.lanReadOnlyBar) {
      els.lanReadOnlyBar.hidden = !readOnly;
      if (readOnly && els.lanReadOnlyText) {
        const reason = state.board?.lan_access?.reason
          || (!canCreate
            ? '局域网只读查看模式 · 如需手写请在电脑设置中开启「局域网手写协作」'
            : '已有白板受保护（只读）· 可新建本设备演草页后同步回电脑');
        els.lanReadOnlyText.textContent = reason;
      }
      if (els.lanNewDraftBtn) {
        els.lanNewDraftBtn.hidden = !(readOnly && canCreate);
      }
    }

    if (els.newBoardBtn) els.newBoardBtn.disabled = !canCreate;
    if (els.saveBtn) els.saveBtn.disabled = readOnly;
    if (els.clearCanvasBtn) els.clearCanvasBtn.disabled = readOnly;
    if (els.undoBtn && readOnly) els.undoBtn.disabled = true;
    if (els.redoBtn && readOnly) els.redoBtn.disabled = true;
    if (els.stampQuestionBtn) els.stampQuestionBtn.disabled = readOnly;
    if (els.insertImageBtn) els.insertImageBtn.disabled = readOnly;

    // 保留平移缩放、激光笔指引、下载 PNG/SVG、查看题面；仅禁用写入类工具。
    document.querySelectorAll('#wbToolDock [data-tool]').forEach((btn) => {
      const tool = btn.getAttribute('data-tool') || '';
      const allowedReadOnly = tool === 'pan' || tool === 'laser';
      if (lan) btn.disabled = readOnly && !allowedReadOnly;
    });
    if (readOnly) {
      if (state.activeTool !== 'pan' && state.activeTool !== 'laser') {
        try { selectTool('pan'); } catch (_) { /* editor 尚未挂载时忽略 */ }
      }
      setSaveBadge('只读模式', 'clean');
    }
  }

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  const QB_TYPESET_CARD_CSS = [
    '.qb-typeset{white-space:pre-wrap;overflow-wrap:anywhere;}',
    '.qb-text-run{display:block;}',
    '.qb-blank{display:inline-block;width:3.8em;height:1.05em;margin:0 .2em;border-bottom:1px solid currentColor;vertical-align:baseline;}',
    '.qb-math{margin:0 .12em;}',
    '.qb-math.is-display{display:block;margin:.38em 0;text-align:center;}',
    '.qb-math-display-group{display:block;margin:.38em 0;text-align:center;}',
    '.qb-parallelogram-symbol{display:inline-block;margin:0 .08em;font-family:"Segoe UI Symbol","Noto Sans Symbols 2",sans-serif;font-size:1.05em;line-height:1;}',
    '.qb-table-wrap{display:block;max-width:100%;margin:.45em 0 .55em;}',
    '.qb-table{border-collapse:collapse;margin:0 auto;white-space:normal;line-height:1.55;font-size:0.88em;}',
    '.qb-table td,.qb-table th{min-width:2.2em;height:1.9em;padding:.2em .6em;border:1px solid #161b22;text-align:center;vertical-align:middle;font-weight:400;}',
  ].join('');

  function renderMathText(container, rawText) {
    if (!container) return;
    const text = String(rawText || '').trim();
    if (!text) {
      container.replaceChildren();
      return;
    }
    if (window.QBRender && typeof window.QBRender.renderTypeset === 'function') {
      window.QBRender.renderTypeset(container, text, { empty: '' });
      return;
    }
    container.textContent = text;
    container.style.whiteSpace = 'pre-wrap';
    if (typeof window.renderMathInElement === 'function') {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '\\[', right: '\\]', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      } catch (_) {
        /* KaTeX fallback to plain text */
      }
    }
  }

  function showToast(message, kind = 'info', durationMs = 2600) {
    const el = els.toast;
    if (!el) return;
    el.textContent = String(message || '');
    el.className = `wb-toast is-visible${kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : ''}`;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.remove('is-visible');
    }, durationMs);
  }

  function readPref(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch (_) {
      return fallback;
    }
  }

  function writePref(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  async function apiJson(url, options = {}) {
    const headers = Object.assign({ 'X-QB-Request': '1' }, options.headers || {});
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const early = window.wbInitialRead;
    const reuse = early && early.url === url && early.body === options.body
      && (options.method || 'GET') === (early.body ? 'POST' : 'GET');
    if (reuse) delete window.wbInitialRead;
    const resp = await (reuse ? early.pending : fetch(url, { ...options, headers }));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  /**
   * 安全地将一段含加粗/行内代码的单行文本与公式渲染进父节点（严禁使用 innerHTML）。
   */
  function appendInlineMarkdownMath(parent, text) {
    const raw = String(text || '');
    if (!raw) return;
    const tokenRe = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\$)\$(?!\$)[^\n$]+?(?<!\\)\$|\*\*[^\n*]+?\*\*|`[^`\n]+?`)/g;
    let cursor = 0;
    let match;
    while ((match = tokenRe.exec(raw)) !== null) {
      if (match.index > cursor) {
        parent.appendChild(document.createTextNode(raw.slice(cursor, match.index)));
      }
      const tok = match[0];
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        const strong = document.createElement('strong');
        strong.className = 'wb-md-strong';
        renderMathText(strong, tok.slice(2, -2));
        parent.appendChild(strong);
      } else if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
        const code = document.createElement('code');
        code.className = 'wb-md-code';
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      } else {
        const mathWrap = document.createElement('span');
        renderMathText(mathWrap, tok);
        parent.appendChild(mathWrap);
      }
      cursor = match.index + tok.length;
    }
    if (cursor < raw.length) {
      parent.appendChild(document.createTextNode(raw.slice(cursor)));
    }
  }

  /**
   * 安全渲染随堂老师 Markdown + LaTeX 回复（纯 DOM 构建，支持标题/分段/列表/引用/独立公式块）。
   */
  function renderCompanionRichText(container, rawText) {
    if (!container) return;
    const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!text) {
      container.replaceChildren();
      return;
    }
    if (!/(?:^|\n)(?:#{1,4}\s|[-*•]\s|\d+[.、)）]\s|>\s|---|\$\$|\\\[)|\*\*|`/.test(text)) {
      renderMathText(container, text);
      return;
    }
    container.replaceChildren();
    container.classList.add('wb-md-body');

    const blocks = [];
    const blockMathRe = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g;
    let cursor = 0;
    let bm;
    while ((bm = blockMathRe.exec(text)) !== null) {
      if (bm.index > cursor) blocks.push({ type: 'text', value: text.slice(cursor, bm.index) });
      blocks.push({ type: 'math', value: bm[0] });
      cursor = bm.index + bm[0].length;
    }
    if (cursor < text.length) blocks.push({ type: 'text', value: text.slice(cursor) });

    let activeList = null;
    let activeListTag = '';
    const flushList = () => {
      activeList = null;
      activeListTag = '';
    };

    for (const blk of blocks) {
      if (blk.type === 'math') {
        flushList();
        const mathDiv = document.createElement('div');
        mathDiv.className = 'wb-md-math-block';
        renderMathText(mathDiv, blk.value);
        container.appendChild(mathDiv);
        continue;
      }
      const lines = blk.value.split('\n');
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          flushList();
          continue;
        }
        if (/^-{3,}$/.test(line) || /^\*{3,}$/.test(line)) {
          flushList();
          container.appendChild(document.createElement('hr')).className = 'wb-md-hr';
          continue;
        }
        const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
        if (headingMatch) {
          flushList();
          const hEl = document.createElement('div');
          hEl.className = `wb-md-h wb-md-h${Math.min(4, headingMatch[1].length)}`;
          appendInlineMarkdownMath(hEl, headingMatch[2]);
          container.appendChild(hEl);
          continue;
        }
        const quoteMatch = /^>\s*(.+)$/.exec(line);
        if (quoteMatch) {
          flushList();
          const qEl = document.createElement('blockquote');
          qEl.className = 'wb-md-quote';
          appendInlineMarkdownMath(qEl, quoteMatch[1]);
          container.appendChild(qEl);
          continue;
        }
        const ulMatch = /^[-*•]\s+(.+)$/.exec(line);
        if (ulMatch) {
          if (activeListTag !== 'ul') {
            activeList = document.createElement('ul');
            activeList.className = 'wb-md-list';
            activeListTag = 'ul';
            container.appendChild(activeList);
          }
          const li = document.createElement('li');
          appendInlineMarkdownMath(li, ulMatch[1]);
          activeList.appendChild(li);
          continue;
        }
        const olMatch = /^(\d+)[.、)）]\s+(.+)$/.exec(line);
        if (olMatch) {
          if (activeListTag !== 'ol') {
            activeList = document.createElement('ol');
            activeList.className = 'wb-md-list is-ordered';
            activeListTag = 'ol';
            container.appendChild(activeList);
          }
          const li = document.createElement('li');
          appendInlineMarkdownMath(li, olMatch[2]);
          activeList.appendChild(li);
          continue;
        }
        flushList();
        const p = document.createElement('p');
        p.className = 'wb-md-p';
        appendInlineMarkdownMath(p, line);
        container.appendChild(p);
      }
    }
  }

  async function apiStreamCompanion(url, payload, { signal, onStart, onStage, onDelta, onThinking } = {}) {
    const resp = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'X-QB-Request': '1',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify({ ...payload, stream: true }),
    });
    const contentType = String(resp.headers.get('Content-Type') || '').toLowerCase();
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      const err = new Error(errData.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = errData;
      throw err;
    }
    if (!contentType.includes('text/event-stream') || !resp.body || typeof resp.body.getReader !== 'function') {
      const data = await resp.json().catch(() => ({}));
      if (data.ok === false) {
        const err = new Error(data.error || '伴学请求失败');
        err.payload = data;
        throw err;
      }
      return data;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalPayload = null;
    let streamError = null;

    const handleBlock = (rawBlock) => {
      const block = rawBlock.replace(/\r\n/g, '\n').trim();
      if (!block) return;
      let eventName = 'message';
      const dataLines = [];
      block.split('\n').forEach((line) => {
        if (line.startsWith(':')) return;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      });
      if (dataLines.length === 0) return;
      let obj = null;
      try {
        obj = JSON.parse(dataLines.join('\n'));
      } catch (_) {
        return;
      }
      if (eventName === 'start') {
        if (typeof onStart === 'function') onStart(obj || {});
      } else if (eventName === 'stage') {
        if (typeof onStage === 'function') onStage(obj || {});
      } else if (eventName === 'delta') {
        const piece = typeof obj?.text === 'string' ? obj.text : '';
        if (piece && typeof onDelta === 'function') onDelta(piece);
      } else if (eventName === 'thinking') {
        const cap = typeof obj?.caption === 'string' ? obj.caption : '';
        if (cap && typeof onThinking === 'function') onThinking(cap);
      } else if (eventName === 'done') {
        finalPayload = obj;
      } else if (eventName === 'error') {
        streamError = new Error(obj?.error || '伴学流式回复中断');
      }
    };

    try {
      let reading = true;
      while (reading) {
        const { done, value } = await reader.read();
        if (done) {
          reading = false;
          buffer += decoder.decode();
        } else if (value) {
          buffer += decoder.decode(value, { stream: true });
        }
        const normalized = buffer.replace(/\r\n/g, '\n');
        const parts = normalized.split('\n\n');
        buffer = parts.pop() || '';
        parts.forEach(handleBlock);
        if (streamError) throw streamError;
      }
      if (buffer.trim()) handleBlock(buffer);
      if (streamError) throw streamError;
      if (!finalPayload) {
        throw new Error('伴学流式回复未收到完成信号');
      }
      if (finalPayload.ok === false) {
        const err = new Error(finalPayload.error || '伴学分析未完成');
        err.payload = finalPayload;
        throw err;
      }
      return finalPayload;
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        /* reader already released */
      }
    }
  }

  function setSaveBadge(text, mode = 'clean') {
    if (!els.saveBadge) return;
    els.saveBadge.setAttribute('data-tip', text);
    els.saveBadge.setAttribute('aria-label', text);
    els.saveBadge.className = `wb-save-dot${mode === 'dirty' ? ' is-dirty' : mode === 'error' ? ' is-error' : ''}`;
  }

  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || Boolean(target.isContentEditable);
  }

  // ------------------------- js-draw 画布适配层 -------------------------

  function applyPaperStyle(style, { persist = true, applyToEditor = true } = {}) {
    const valid = ['blank', 'grid', 'dot', 'ruled'];
    const next = valid.includes(style) ? style : 'blank';
    state.paperStyle = next;
    writePref(STORAGE_KEYS.paperStyle, next);

    if (els.canvasStage) {
      els.canvasStage.classList.remove('paper-blank', 'paper-grid', 'paper-dot', 'paper-ruled');
      els.canvasStage.classList.add(`paper-${next}`);
    }
    if (els.paperSegmented) {
      els.paperSegmented.querySelectorAll('button[data-paper]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.paper === next);
      });
    }

    if (applyToEditor && state.editor && window.jsdraw) {
      const { BackgroundComponentBackgroundType, Color4 } = window.jsdraw;
      const bgType =
        next === 'grid'
          ? BackgroundComponentBackgroundType.Grid
          : next === 'blank'
            ? BackgroundComponentBackgroundType.SolidColor
            : BackgroundComponentBackgroundType.None;
      const bgColor =
        next === 'grid' || next === 'blank'
          ? Color4.ofRGBA(0.992, 0.996, 0.994, 1)
          : Color4.transparent;
      state.suppressCommandEvents = true;
      try {
        state.editor.dispatchNoAnnounce(
          state.editor.setBackgroundStyle({
            color: bgColor,
            type: bgType,
            autoresize: true,
          }),
          false,
        );
      } finally {
        state.suppressCommandEvents = false;
      }
      if (persist && state.board) scheduleAutoSave();
    }
  }

  function applyPalmRejection(enabled) {
    state.palmReject = Boolean(enabled);
    writePref(STORAGE_KEYS.palmReject, state.palmReject ? '1' : '0');
    if (els.palmRejectBtn) {
      els.palmRejectBtn.setAttribute('aria-pressed', String(state.palmReject));
      els.palmRejectBtn.classList.toggle('is-active', state.palmReject);
    }
    if (els.palmRejectState) {
      els.palmRejectState.textContent = state.palmReject ? '开' : '关';
    }
    if (state.editor && window.jsdraw) {
      const panTools = state.editor.toolController.getMatchingTools(window.jsdraw.PanZoomTool);
      panTools.forEach((tool) => {
        if (typeof tool.setModeEnabled === 'function') {
          tool.setModeEnabled(window.jsdraw.PanZoomMode.OneFingerTouchGestures, state.palmReject);
        }
      });
    }
  }

  function getStylusTelemetry() {
    if (!state.stylusTelemetry && window.WhiteboardInkEngine && typeof window.WhiteboardInkEngine.createStylusTelemetryTracker === 'function') {
      state.stylusTelemetry = window.WhiteboardInkEngine.createStylusTelemetryTracker();
    }
    return state.stylusTelemetry;
  }

  function getActivePenSlot() {
    if (!state.activeTool || !state.activeTool.startsWith('pen-')) return null;
    const idx = Number(state.activeTool.slice(4));
    const tool = state.tools.pens[idx];
    const cfg = state.penConfigs[idx];
    if (!tool || !cfg) return null;
    return { idx, tool, cfg };
  }

  function updateStylusStatusUi({ force = false } = {}) {
    if (!els.stylusStatusBar || !els.stylusStatusText) return;
    if (!force && (!els.toolPopover || els.toolPopover.hidden || !els.popPen || els.popPen.hidden)) return;
    const now = performance.now();
    if (!force && now - state.stylusUiUpdateAt < 40) return;
    state.stylusUiUpdateAt = now;

    const tracker = getStylusTelemetry();
    const info = tracker ? tracker.getState() : null;
    const kind = info ? info.statusKind : 'idle';
    els.stylusStatusBar.classList.toggle('is-ready', kind === 'ready');
    els.stylusStatusBar.classList.toggle('is-warn', kind === 'warn');
    els.stylusStatusText.textContent = info ? info.statusText : '落笔自动检测数位笔压感与采样率';
    if (els.stylusMeterFill) {
      const pct = info && info.samples > 0 ? Math.max(4, Math.min(100, Math.round(info.lastPressure * 100))) : 0;
      els.stylusMeterFill.style.width = `${pct}%`;
    }
  }

  function attachCoalescedPenPipeline(editor) {
    if (!editor || typeof editor.handleHTMLPointerEvent !== 'function' || editor.__wbCoalescedPatched) return;
    editor.__wbCoalescedPatched = true;
    const origHandle = editor.handleHTMLPointerEvent.bind(editor);

    editor.handleHTMLPointerEvent = function (kind, evt) {
      const tracker = getStylusTelemetry();
      const isDown = kind === 'pointerdown';
      const isMove = kind === 'pointermove' && evt && evt.buttons !== 0;

      if (tracker && evt && (isDown || isMove)) {
        const coalescedForTel = isMove && typeof evt.getCoalescedEvents === 'function'
          ? evt.getCoalescedEvents()
          : null;
        if (coalescedForTel && coalescedForTel.length > 0) {
          for (let i = 0; i < coalescedForTel.length; i += 1) {
            const ce = coalescedForTel[i];
            tracker.record({
              pointerType: ce.pointerType || evt.pointerType,
              pressure: ce.pressure,
              timeStamp: ce.timeStamp,
              isDown: false,
              isMove: true,
            });
          }
        } else {
          tracker.record({
            pointerType: evt.pointerType,
            pressure: evt.pressure,
            timeStamp: evt.timeStamp,
            isDown,
            isMove,
          });
        }
        updateStylusStatusUi();
      }

      if (isMove && evt && window.jsdraw && window.jsdraw.Pointer && typeof window.jsdraw.Pointer.ofEvent === 'function') {
        const activeSlot = getActivePenSlot();
        const activePen = activeSlot ? activeSlot.tool : null;
        if (activePen && typeof activePen.__wbCanAcceptCoalesced === 'function' && activePen.__wbCanAcceptCoalesced(evt.pointerId)) {
          const coalesced = typeof evt.getCoalescedEvents === 'function' ? evt.getCoalescedEvents() : [];
          let pushedIntermediate = false;
          if (coalesced.length > 1) {
            for (let i = 0; i < coalesced.length - 1; i += 1) {
              const ptr = window.jsdraw.Pointer.ofEvent(coalesced[i], true, editor.viewport, editor.renderingRegion);
              if (activePen.__wbPushCoalescedPointer(ptr)) {
                pushedIntermediate = true;
              }
            }
          }
          const pushPredicted = () => {
            if (!activePen.builder || typeof activePen.builder.setPredictedPoints !== 'function') return;
            if (typeof evt.getPredictedEvents !== 'function') return;
            const rawPred = evt.getPredictedEvents();
            if (!rawPred || !rawPred.length) {
              activePen.builder.setPredictedPoints([]);
              return;
            }
            const predStrokePts = [];
            const limit = Math.min(2, rawPred.length);
            for (let i = 0; i < limit; i += 1) {
              const p = window.jsdraw.Pointer.ofEvent(rawPred[i], true, editor.viewport, editor.renderingRegion);
              if (p) predStrokePts.push(activePen.toStrokePoint(p));
            }
            activePen.builder.setPredictedPoints(predStrokePts);
          };

          // 合并单次 pointermove 内的湿墨重绘：拦截 origHandle 内部的 previewStroke，注入预测帧后统一只重绘一次
          const hasPreviewFn = typeof activePen.previewStroke === 'function';
          const realPreviewStroke = hasPreviewFn ? activePen.previewStroke : null;
          const hasOwnPreview = hasPreviewFn && Object.prototype.hasOwnProperty.call(activePen, 'previewStroke');
          let deferredPreview = false;
          if (hasPreviewFn) {
            activePen.previewStroke = function deferredPreviewShim() {
              deferredPreview = true;
            };
          }
          let handled = false;
          try {
            handled = origHandle(kind, evt);
          } finally {
            if (hasPreviewFn) {
              if (hasOwnPreview) activePen.previewStroke = realPreviewStroke;
              else delete activePen.previewStroke;
            }
          }
          if (!handled) {
            // js-draw 内置 2px 位移截断会吞掉写小汉字/下标时的细微笔画（笔/鼠/触控均适用），补回 >= 0.45px 细节并仅重绘一次
            const finalPtr = window.jsdraw.Pointer.ofEvent(evt, true, editor.viewport, editor.renderingRegion);
            const pushedFinal = activePen.__wbPushCoalescedPointer(finalPtr);
            if (pushedIntermediate || pushedFinal) {
              if (editor.pointers) editor.pointers[evt.pointerId] = finalPtr;
              pushPredicted();
              if (typeof activePen.previewStroke === 'function') activePen.previewStroke();
              if (typeof evt.preventDefault === 'function') evt.preventDefault();
              return true;
            }
            if (deferredPreview && typeof activePen.previewStroke === 'function') {
              activePen.previewStroke();
            }
          } else {
            if (typeof evt.getPredictedEvents === 'function') {
              pushPredicted();
              deferredPreview = true;
            }
            if (deferredPreview && typeof activePen.previewStroke === 'function') {
              activePen.previewStroke();
            }
          }
          return handled;
        }
      }

      return origHandle(kind, evt);
    };
  }

  function attachWebViewInkBoost(editor) {
    if (typeof state.inkCleanup === 'function') {
      state.inkCleanup();
      state.inkCleanup = null;
    }
    // #79 Part 2: js-draw 内置的 Pi Delegated Ink Presenter 已经通过 builder.inkTrailStyle()
    // 接管了 .imageEditorRenderArea 的硬件低延迟笔迹呈现；此处不再重复调用
    // navigator.ink.requestPresenter()，彻底消除双 presenter 竞争造成的光标闪烁与坐标跳动。
    void editor;
  }

  function hexToColor4(hex, alpha = 1) {
    const { Color4 } = window.jsdraw;
    const base = Color4.fromHex(hex || '#1e293b');
    if (alpha >= 0.999) return base;
    return Color4.ofRGBA(base.r, base.g, base.b, alpha);
  }

  function loadSavedPenConfigs() {
    try {
      const raw = readPref(STORAGE_KEYS.penConfigs, '');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (let i = 0; i < Math.min(state.penConfigs.length, parsed.length); i += 1) {
        const saved = parsed[i];
        if (!saved || typeof saved !== 'object') continue;
        const cfg = state.penConfigs[i];
        if (typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color)) cfg.color = saved.color;
        if (Number.isFinite(Number(saved.thickness)) && Number(saved.thickness) >= 1) {
          cfg.thickness = Math.min(cfg.max || 36, Math.max(1, Number(saved.thickness)));
        }
        if (typeof saved.nib === 'string' && ['fountain', 'ballpoint', 'marker'].includes(saved.nib) && !cfg.isHighlighter) {
          cfg.nib = saved.nib;
        }
        if (typeof saved.dashed === 'boolean') cfg.dashed = saved.dashed;
        if (typeof saved.stabilization === 'boolean') cfg.stabilization = saved.stabilization;
        if (typeof saved.autocorrect === 'boolean') cfg.autocorrect = saved.autocorrect;
        if (typeof saved.scratchErase === 'boolean') cfg.scratchErase = saved.scratchErase;
        if (typeof saved.snapAnchors === 'boolean') cfg.snapAnchors = saved.snapAnchors;
        if (typeof saved.pressure === 'boolean') cfg.pressure = saved.pressure;
      }
      // 一次性低延迟迁移：旧版默认开启弹簧防抖（造成数位板明显跟手滞后），升级后默认切换为直出低延迟，此后仍尊重用户手动开启
      if (readPref(STORAGE_KEYS.stylusLowLatencyMigrated, '') !== '1') {
        state.penConfigs.forEach((cfg) => { cfg.stabilization = false; });
        writePref(STORAGE_KEYS.stylusLowLatencyMigrated, '1');
        savePenConfigs();
      }
    } catch (_) {
      /* ignore corrupted pen prefs */
    }
    try {
      if (readPref(STORAGE_KEYS.stylusLowLatencyMigrated, '') !== '1') {
        writePref(STORAGE_KEYS.stylusLowLatencyMigrated, '1');
      }
      const savedCurve = readPref(STORAGE_KEYS.pressureCurve, 'standard');
      if (['soft', 'standard', 'firm'].includes(savedCurve)) {
        state.pressureCurve = savedCurve;
      }
      state.velocityPressure = readPref(STORAGE_KEYS.velocityPressure, '0') === '1';
      const rawLaser = readPref(STORAGE_KEYS.laserConfig, '');
      if (rawLaser) {
        const parsedLaser = JSON.parse(rawLaser);
        if (parsedLaser && ['trail', 'linger', 'spotlight'].includes(parsedLaser.mode)) {
          state.laserConfig.mode = parsedLaser.mode;
        }
        if (parsedLaser && typeof parsedLaser.color === 'string' && /^#[0-9a-f]{6}$/i.test(parsedLaser.color)) {
          state.laserConfig.color = parsedLaser.color;
        }
      }
      const savedHold = Number(readPref(STORAGE_KEYS.holdDelayMs, '750'));
      if ([500, 750, 1100].includes(savedHold)) {
        state.holdDelayMs = savedHold;
      }
      const savedPenTool = String(readPref(STORAGE_KEYS.activePenTool, '') || '').trim();
      if (isPenCycleTool(savedPenTool)) {
        state.lastPenTool = savedPenTool;
        state.activeTool = savedPenTool;
      }
    } catch (_) {
      /* ignore corrupted laser prefs */
    }
  }

  function savePenConfigs() {
    try {
      const payload = state.penConfigs.map((cfg) => ({
        color: cfg.color,
        thickness: cfg.thickness,
        nib: cfg.nib || (cfg.isHighlighter ? 'highlighter' : 'fountain'),
        dashed: Boolean(cfg.dashed),
        stabilization: Boolean(cfg.stabilization),
        autocorrect: Boolean(cfg.autocorrect),
        scratchErase: Boolean(cfg.scratchErase),
        snapAnchors: Boolean(cfg.snapAnchors),
        pressure: Boolean(cfg.pressure),
      }));
      writePref(STORAGE_KEYS.penConfigs, JSON.stringify(payload));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  function saveLaserConfig() {
    try {
      writePref(STORAGE_KEYS.laserConfig, JSON.stringify(state.laserConfig));
    } catch (_) {
      /* ignore storage errors */
    }
    syncCurrentPenUI();
  }

  function resolveStrokeFactory(shape, pressure, cfg) {
    const jd = window.jsdraw;
    if (!jd) return null;
    const useCustomDirect = [
      'line', 'arrow', 'rect', 'circle', 'triangle', 'axes', 'check', 'cross',
      'cuboid', 'cylinder', 'cone', 'pyramid',
    ].includes(shape);
    if (useCustomDirect && window.WhiteboardInkEngine) {
      return createDirectShapeStrokeFactory(shape, cfg);
    }
    if (shape === 'line') return jd.makeLineBuilder;
    if (shape === 'arrow') return jd.makeArrowBuilder;
    if (shape === 'rect') return jd.makeOutlinedRectangleBuilder;
    if (shape === 'circle') return jd.makeOutlinedCircleBuilder;
    if (window.WhiteboardInkEngine && typeof window.WhiteboardInkEngine.createWritingStrokeFactory === 'function') {
      return window.WhiteboardInkEngine.createWritingStrokeFactory(jd, {
        nib: cfg?.isHighlighter ? 'highlighter' : (cfg?.nib || 'fountain'),
        pressureEnabled: Boolean(pressure),
        isHighlighter: Boolean(cfg?.isHighlighter),
        stabilization: Boolean(cfg?.stabilization),
      });
    }
    return pressure ? jd.makePressureSensitiveFreehandLineBuilder : jd.makeFreehandLineBuilder;
  }

  function getGridSnapStepPx() {
    if (!state.gridSnap) return 0;
    return state.paperStyle === 'grid' ? 28 : 24;
  }

  function getGridSnapStepCanvas(viewport) {
    const px = getGridSnapStepPx();
    if (!px || !viewport) return 0;
    const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
    return px / scale;
  }

  function createDirectShapeStrokeFactory(shapeType, cfg) {
    return (startPoint, viewport) => {
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      let endPoint = startPoint;
      let builtShapeScreen = null;

      const buildStroke = () => {
        if (!jd || !engine || !viewport) return null;
        const p0 = viewport.canvasToScreen(startPoint.pos);
        const p1 = viewport.canvasToScreen(endPoint.pos);
        const gridStepPx = (!state.keyHold.alt && typeof getGridSnapStepPx === 'function') ? getGridSnapStepPx() : 0;
        const s0 = gridStepPx > 1 && engine.snapPointToGrid ? engine.snapPointToGrid({ x: p0.x, y: p0.y }, gridStepPx) : { x: p0.x, y: p0.y };
        let s1 = gridStepPx > 1 && engine.snapPointToGrid ? engine.snapPointToGrid({ x: p1.x, y: p1.y }, gridStepPx) : { x: p1.x, y: p1.y };
        const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
        const widthCanvas = Math.max(0.8, (cfg?.thickness || 3) / scale);
        const dashLen = Math.max(9, (cfg?.thickness || 3) * 3.1);
        const gapLen = Math.max(6, (cfg?.thickness || 3) * 2.2);
        const isDashed = Boolean(cfg?.dashed);
        const shiftHeld = Boolean(state.keyHold.shift);

        let shape = null;
        if (['triangle', 'axes', 'check', 'cross', 'cuboid', 'cylinder', 'cone', 'pyramid'].includes(shapeType)) {
          shape = engine.buildDirectShape(shapeType, s0, s1, { dashed: isDashed, shiftHeld, gridStep: gridStepPx });
        } else if (shapeType === 'line' || shapeType === 'arrow') {
          if (engine.dist(s0, s1) < 2) return null;
          const snapped = engine.snapSegmentAngle(s0, s1, {
            forceStepDeg: shiftHeld ? 15 : null,
            softOrthoDeg: 4,
            softDiagDeg: 2.5,
          });
          s1 = snapped.end;
          const len = engine.dist(snapped.start, snapped.end);
          shape = engine.recomputeAnchors({
            kind: shapeType,
            label: shapeType === 'arrow' ? '箭头' : '直线',
            start: snapped.start,
            end: snapped.end,
            headSize: Math.max(10, Math.min(26, len * 0.22)),
            dashed: isDashed,
          });
        } else if (shapeType === 'rect') {
          let w = s1.x - s0.x;
          let h = s1.y - s0.y;
          if (Math.abs(w) < 2 && Math.abs(h) < 2) return null;
          if (shiftHeld) {
            const side = Math.max(Math.abs(w), Math.abs(h));
            w = (w >= 0 ? 1 : -1) * side;
            h = (h >= 0 ? 1 : -1) * side;
          }
          shape = engine.recomputeAnchors({
            kind: 'rect',
            label: shiftHeld ? '正方形' : '矩形',
            vertices: [
              { x: s0.x, y: s0.y },
              { x: s0.x + w, y: s0.y },
              { x: s0.x + w, y: s0.y + h },
              { x: s0.x, y: s0.y + h },
            ],
            dashed: isDashed,
          });
        } else if (shapeType === 'circle') {
          const diam = engine.dist(s0, s1);
          if (diam < 4) return null;
          const cx = (s0.x + s1.x) / 2;
          const cy = (s0.y + s1.y) / 2;
          const r = Math.max(2, diam / 2);
          shape = engine.recomputeAnchors({
            kind: 'circle',
            label: '圆形',
            cx,
            cy,
            rx: r,
            ry: r,
            rotation: 0,
            dashed: isDashed,
            dashedBackHalf: false,
          });
        }

        builtShapeScreen = shape;
        if (!shape) return null;
        const subpaths = engine.buildShapeSubpaths(shape, { dashLen, gapLen });
        return engine.buildJsDrawStrokeFromSubpaths(jd, viewport, subpaths, {
          color: startPoint.color,
          widthCanvas,
          isScreenSpace: true,
        });
      };

      return {
        getBBox() {
          const st = buildStroke();
          return st ? st.getBBox() : new jd.Rect2(startPoint.pos.x, startPoint.pos.y, 1, 1);
        },
        addPoint(pt) {
          endPoint = pt;
        },
        preview(renderer) {
          const st = buildStroke();
          if (st) st.render(renderer, viewport.visibleRect);
        },
        build() {
          const st = buildStroke();
          if (st && builtShapeScreen) {
            const shapeCanvas = convertShapeScreenToCanvas(builtShapeScreen, viewport, jd);
            if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
              state.shapeAnchorMap.set(st.getId(), shapeCanvas.anchors);
            }
            if (shapeCanvas) {
              const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
              const entry = registerSnappedShape({
                element: st,
                rawStroke: null,
                shapeScreen: shapeCanvas,
                color: startPoint.color,
                widthCanvas: Math.max(0.8, (cfg?.thickness || 3) / scale),
                dashLen: Math.max(9, (cfg?.thickness || 3) * 3.1) / scale,
                gapLen: Math.max(6, (cfg?.thickness || 3) * 2.2) / scale,
              });
              if (entry && shapeCanvas.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
                schedulePerpendicularAxesCheck(entry);
              }
            }
          }
          if (st) return st;
          return jd.makeLineBuilder(startPoint, viewport).build();
        },
      };
    };
  }

  function applyPenConfig(index, { persist = false } = {}) {
    const tool = state.tools.pens[index];
    const cfg = state.penConfigs[index];
    if (!tool || !cfg || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(cfg.color, cfg.alpha));
    if (typeof tool.setThickness === 'function') tool.setThickness(cfg.thickness);
    if (typeof tool.setPressureSensitivityEnabled === 'function') tool.setPressureSensitivityEnabled(Boolean(cfg.pressure));
    if (typeof tool.setHasStabilization === 'function') tool.setHasStabilization(Boolean(cfg.stabilization));
    if (cfg.stabilization && typeof tool.getInputMapper === 'function') {
      const mapper = tool.getInputMapper();
      const lowLagOpts = window.WhiteboardInkEngine && window.WhiteboardInkEngine.LOW_LAG_STABILIZER_OPTIONS;
      if (mapper && mapper.options && lowLagOpts) {
        Object.assign(mapper.options, lowLagOpts);
      }
    }
    // 由我们自定义的智能停顿图形引擎接管 Draw & Hold，关闭 js-draw 内置的简易矩形纠偏以免冲突
    if (typeof tool.setStrokeAutocorrectEnabled === 'function') tool.setStrokeAutocorrectEnabled(false);
    const factory = resolveStrokeFactory(cfg.shape, cfg.pressure, cfg);
    if (factory && typeof tool.setStrokeFactory === 'function') tool.setStrokeFactory(factory);

    applyPenBarSample(index);
    if (state.activeTool === `pen-${index}`) syncCanvasStageCursorAttr();
    syncCurrentPenUI();
    if (persist) savePenConfigs();
  }

  function applyPenBarSample(index) {
    const cfg = state.penConfigs[index];
    if (!cfg || !els.toolDock) return;
    const sample = computeStrokeSampleStyle(cfg);
    const btn = els.toolDock.querySelector(`button[data-tool="pen-${index}"]`);
    if (btn) {
      btn.classList.toggle('is-dashed-pen', sample.dashed);
      btn.style.setProperty('--pen-bar-color', sample.color);
      btn.style.setProperty('--pen-bar-h', `${sample.heightPx}px`);
      btn.style.setProperty('--pen-bar-w', `${sample.widthPx}px`);
      btn.style.setProperty('--pen-bar-alpha', String(sample.opacity));
      btn.style.setProperty('--pen-bar-dash', `${sample.dashPx}px`);
      btn.style.setProperty('--pen-bar-gap', `${sample.gapPx}px`);
    }
    const dot = els.toolDock.querySelector(`[data-dot="pen-${index}"]`);
    if (dot) {
      dot.style.backgroundColor = sample.color;
    }
  }

  function syncAllPenBarSamples() {
    for (let i = 0; i < state.penConfigs.length; i += 1) {
      applyPenBarSample(i);
    }
  }

  function applySwatchVisualToEl(el, toolKey) {
    if (!el) return;
    const isLaser = toolKey === 'laser';
    if (isLaser) {
      el.classList.add('is-laser');
      el.classList.remove('is-dashed', 'is-highlighter');
      el.style.setProperty('--swatch-color', state.laserConfig.color || '#ef4444');
      el.style.setProperty('--swatch-h', '10px');
      el.style.setProperty('--swatch-alpha', '1');
      return;
    }
    el.classList.remove('is-laser');
    const idx = String(toolKey || '').startsWith('pen-') ? Number(toolKey.slice(4)) : 0;
    const cfg = state.penConfigs[idx] || state.penConfigs[0];
    const sample = computeStrokeSampleStyle(cfg);
    el.classList.toggle('is-dashed', sample.dashed);
    el.classList.toggle('is-highlighter', sample.isHighlighter);
    el.style.setProperty('--swatch-color', sample.color);
    el.style.setProperty('--swatch-h', `${Math.max(2.4, sample.heightPx)}px`);
    el.style.setProperty('--swatch-alpha', String(sample.opacity));
    el.style.setProperty('--swatch-dash', `${sample.dashPx}px`);
    el.style.setProperty('--swatch-gap', `${sample.gapPx}px`);
  }

  function syncCurrentPenUI() {
    if (!els.currentPenPill) return;
    const activeIsPen = isPenCycleTool(state.activeTool);
    const displayTool = activeIsPen
      ? state.activeTool
      : (isPenCycleTool(state.lastPenTool) ? state.lastPenTool : 'pen-0');
    const meta = PEN_TOOL_META[displayTool] || PEN_TOOL_META['pen-0'];
    const indexText = `${meta.index}/${meta.total}`;
    els.currentPenPill.classList.toggle('is-non-pen', !activeIsPen);
    els.currentPenPill.classList.toggle('is-laser', activeIsPen && displayTool === 'laser');
    els.currentPenPill.dataset.penTool = displayTool;
    if (els.currentPenName) els.currentPenName.textContent = meta.name;
    if (els.currentPenIndex) els.currentPenIndex.textContent = indexText;
    applySwatchVisualToEl(els.currentPenSwatch, displayTool);
    els.currentPenPill.setAttribute(
      'aria-label',
      activeIsPen
        ? `当前画笔：${meta.name} ${indexText}，点击打开画笔属性`
        : `上次画笔：${meta.name} ${indexText}，按 X 可切回，点击打开属性`,
    );
  }

  function announceToolChange(toolKey) {
    if (!els.toolAnnouncer) return;
    const meta = PEN_TOOL_META[toolKey];
    if (!meta) return;
    const suffix = toolKey === 'laser' ? '（常驻激光）' : '';
    // 清空再赋值，确保读屏软件在连续切换时每次都播报
    els.toolAnnouncer.textContent = '';
    els.toolAnnouncer.textContent = `已切换到${meta.name}${suffix}，${meta.index}/${meta.total}`;
  }

  function showPenSwitchHud(toolKey) {
    if (!els.penHud || !els.canvasStage) return;
    const meta = PEN_TOOL_META[toolKey];
    if (!meta) return;
    if (els.penHudLabel) els.penHudLabel.textContent = meta.name;
    if (els.penHudIndex) els.penHudIndex.textContent = `${meta.index}/${meta.total}`;
    applySwatchVisualToEl(els.penHudSwatch, toolKey);
    els.penHud.dataset.penTool = toolKey;
    els.penHud.hidden = false;

    const stageW = els.canvasStage.clientWidth || 960;
    const stageH = els.canvasStage.clientHeight || 640;
    const hudW = els.penHud.offsetWidth || 152;
    const hudH = els.penHud.offsetHeight || 32;
    const pos = computePenHudPosition({
      pointerPos: state.lastPointerStagePos,
      stageWidth: stageW,
      stageHeight: stageH,
      hudWidth: hudW,
      hudHeight: hudH,
    });
    els.penHud.style.setProperty('--hud-x', `${pos.x}px`);
    els.penHud.style.setProperty('--hud-y', `${pos.y}px`);
    els.penHud.classList.add('is-visible');

    clearTimeout(state.penHudTimer);
    clearTimeout(state.penHudHideTimer);
    state.penHudTimer = setTimeout(() => {
      if (!els.penHud) return;
      els.penHud.classList.remove('is-visible');
      state.penHudHideTimer = setTimeout(() => {
        if (els.penHud && !els.penHud.classList.contains('is-visible')) {
          els.penHud.hidden = true;
        }
      }, 180);
    }, 1200);
  }

  function applyPenCycleSelection(toolKey, { showHud = true } = {}) {
    // 清除任意临时按住状态，确保循环到激光笔时是“常驻激光”而非临时态
    state.keyHold.tempTool = null;
    state.keyHold.prevTool = null;
    state.keyHold.holdKey = null;
    state.keyHold.holdStartedAt = 0;
    selectTool(toolKey, { togglePopover: false, temporary: false, persistPen: true, announce: true });
    if (showHud) showPenSwitchHud(toolKey);
    if (toolKey === 'laser') {
      showToast('激光笔（常驻）· 按 X 切回墨黑钢笔', 'info', 2000);
    }
  }

  function cyclePenTool(direction = 1, { showHud = true } = {}) {
    const nextTool = computeNextPenTool({
      activeTool: state.activeTool,
      lastPenTool: state.lastPenTool,
      direction,
      pendingTool: state.pendingPenSwitch ? state.pendingPenSwitch.toolKey : null,
    });
    if (state.isStrokeActive) {
      state.pendingPenSwitch = { toolKey: nextTool, showHud };
      return nextTool;
    }
    state.pendingPenSwitch = null;
    applyPenCycleSelection(nextTool, { showHud });
    return nextTool;
  }

  function flushPendingPenCycle() {
    const pending = state.pendingPenSwitch;
    if (!pending) return;
    state.pendingPenSwitch = null;
    applyPenCycleSelection(pending.toolKey, { showHud: pending.showHud });
  }

  // #156：5 枚 24×24 极简动态墨色 SVG 笔尖光标（占位色 #1F2933 在运行时替换为当前墨水色）
  const TOOL_CURSOR_SVGS = {
    fountain: {
      hx: 3,
      hy: 21,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M3 21L6.5 11.5L13.5 4.5L19.5 10.5L12.5 17.5L3 21Z" fill="#FFFFFF" fill-opacity="0.92" stroke="#374151" stroke-width="1.4" stroke-linejoin="round"/><path d="M3 21L9.5 14.5" stroke="#374151" stroke-width="1.2" stroke-linecap="round"/><circle cx="10.5" cy="13.5" r="1.4" fill="#1F2933"/><path d="M3 21L6.2 17.8L4.8 16.4L3 21Z" fill="#1F2933"/></svg>',
    },
    brush: {
      hx: 2,
      hy: 22,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path d="M12.8 11.2L19.6 4.4C20.2 3.8 21.1 3.8 21.6 4.3C22.1 4.8 22.1 5.7 21.5 6.3L14.7 13.1L12.8 11.2Z" fill="#FFFFFF" fill-opacity="0.94" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M10.4 13.6L12.8 11.2L14.7 13.1L12.3 15.5L10.4 13.6Z" fill="#D1D5DB" stroke="#374151" stroke-width="1.2" stroke-linejoin="round"/><path d="M2 22C2.9 18.8 5.2 15.5 8.8 14.2C9.6 13.9 10.1 13.7 10.4 13.6L12.3 15.5C12.2 15.8 12 16.3 11.7 17.1C10.4 20.5 6.2 22 2 22Z" fill="#1F2933" stroke="#FFFFFF" stroke-width="0.9" stroke-linejoin="round"/></svg>',
    },
    pencil: {
      hx: 3,
      hy: 21,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M16.8 3.6L20.4 7.2L9.2 18.4L3 21L5.6 14.8L16.8 3.6Z" fill="#FFFFFF" fill-opacity="0.94" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M14.2 6.2L17.8 9.8" stroke="#6B7280" stroke-width="1.1"/><path d="M5.6 14.8L9.2 18.4" stroke="#374151" stroke-width="1.2"/><path d="M3 21L4.7 16.9L7.1 19.3L3 21Z" fill="#1F2933"/></svg>',
    },
    fineliner: {
      hx: 3,
      hy: 21,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M17.2 3.8L20.2 6.8L10.6 16.4L7.6 13.4L17.2 3.8Z" fill="#FFFFFF" fill-opacity="0.94" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M7.6 13.4L5.2 17.8L6.2 18.8L10.6 16.4Z" fill="#E5E7EB" stroke="#374151" stroke-width="1.2" stroke-linejoin="round"/><path d="M5.2 17.8L3 21" stroke="#1F2933" stroke-width="1.8" stroke-linecap="round"/><path d="M14.2 6.8L17.2 9.8" stroke="#1F2933" stroke-width="1.35"/></svg>',
    },
    highlighter: {
      hx: 4,
      hy: 20,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M15.4 3.8L20.2 8.6L11.6 17.2L6.8 12.4L15.4 3.8Z" fill="#FFFFFF" fill-opacity="0.92" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M6.8 12.4L11.6 17.2L7.8 19.5L4 20L4.5 16.2L6.8 12.4Z" fill="#1F2933" fill-opacity="0.55" stroke="#374151" stroke-width="1.2" stroke-linejoin="round"/><line x1="4" y1="20" x2="7.8" y2="19.5" stroke="#1F2933" stroke-width="2" stroke-linecap="round"/></svg>',
    },
    eraser: {
      hx: 6,
      hy: 20,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M14.2 4.2L20.2 10.2C20.9 10.9 20.9 12 20.2 12.7L11.9 21H6.6L3.6 18C2.9 17.3 2.9 16.2 3.6 15.5L11.7 4.2C12.4 3.5 13.5 3.5 14.2 4.2Z" fill="#FFFFFF" fill-opacity="0.95" stroke="#374151" stroke-width="1.4" stroke-linejoin="round"/><path d="M8.6 9.8L14.6 15.8" stroke="#374151" stroke-width="1.2"/><path d="M3.6 15.5L6.6 18L11.9 21H6.6L3.6 18C2.9 17.3 2.9 16.2 3.6 15.5Z" fill="#E5E7EB"/></svg>',
    },
  };

  function buildToolCursorUrl(kind, inkHex = '#1F2933') {
    const tpl = TOOL_CURSOR_SVGS[kind];
    if (!tpl) return '';
    const safeInk = /^#[0-9a-fA-F]{3,8}$/.test(String(inkHex || '')) ? String(inkHex) : '#1F2933';
    const colored = tpl.svg.replaceAll('#1F2933', safeInk);
    const encoded = encodeURIComponent(colored)
      .replace(/%20/g, ' ')
      .replace(/%3D/g, '=')
      .replace(/%3A/g, ':')
      .replace(/%2F/g, '/');
    return `url("data:image/svg+xml,${encoded}") ${tpl.hx} ${tpl.hy}, crosshair`;
  }

  // 工具栏图标 ↔ 画布动态笔尖光标 1:1 映射（均 45° 朝左下，与设计稿完全一致）
  function resolveToolCursorKind(toolKey, penConfigs = state.penConfigs) {
    const key = String(toolKey || 'pen-0');
    if (key === 'eraser') return 'eraser';
    if (!key.startsWith('pen-')) return '';
    const idx = Number(key.slice(4));
    const cfg = Array.isArray(penConfigs) ? penConfigs[idx] : null;
    if (cfg?.isHighlighter || cfg?.nib === 'highlighter') return 'highlighter';
    if (cfg?.nib === 'brush' || cfg?.shape === 'brush' || cfg?.nib === 'marker') return 'brush';
    if (cfg?.nib === 'pencil') return 'pencil';
    if (idx === 1) return 'pencil';
    if (idx === 2) return 'fineliner';
    if (idx === 3) return 'brush';
    return 'fountain';
  }

  function syncCanvasStageCursorAttr() {
    if (!els.canvasStage) return;
    const toolKey = String(state.activeTool || 'pen-0');
    els.canvasStage.dataset.tool = toolKey;
    const cursorKind = resolveToolCursorKind(toolKey, state.penConfigs);
    if (toolKey.startsWith('pen-') && cursorKind) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (cfg) {
        els.canvasStage.dataset.nib = cfg.isHighlighter ? 'highlighter' : (cfg.nib || 'fountain');
      } else {
        delete els.canvasStage.dataset.nib;
      }
      const cursorUrl = buildToolCursorUrl(cursorKind, cfg?.color || '#1F2933');
      if (cursorUrl) {
        els.canvasStage.dataset.toolCursor = cursorKind;
        els.canvasStage.style.setProperty('--wb-tool-cursor', cursorUrl);
      }
    } else if (cursorKind === 'eraser') {
      delete els.canvasStage.dataset.nib;
      const cursorUrl = buildToolCursorUrl('eraser', '#1F2933');
      els.canvasStage.dataset.toolCursor = 'eraser';
      els.canvasStage.style.setProperty('--wb-tool-cursor', cursorUrl);
    } else {
      delete els.canvasStage.dataset.nib;
      delete els.canvasStage.dataset.toolCursor;
      els.canvasStage.style.removeProperty('--wb-tool-cursor');
    }
  }

  function updatePenSizeSliderPreviewLightweight(idx) {
    const cfg = state.penConfigs[idx];
    if (!cfg) return;
    if (els.popSizeValue) els.popSizeValue.textContent = `${cfg.thickness}px`;
    if (els.popStrokePath) {
      const strokePx = Math.max(1.4, Math.min(cfg.isHighlighter ? 16 : 10, cfg.thickness * (cfg.isHighlighter ? 0.52 : 0.95)));
      els.popStrokePath.setAttribute('d', 'M12 16 C 58 6, 98 22, 148 12 S 188 10, 208 14');
      els.popStrokePath.setAttribute('fill', 'none');
      els.popStrokePath.setAttribute('stroke', cfg.color);
      els.popStrokePath.setAttribute('stroke-width', String(strokePx));
      els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
      if (cfg.dashed) {
        els.popStrokePath.setAttribute('stroke-dasharray', `${Math.max(7, strokePx * 2.5)} ${Math.max(5, strokePx * 1.8)}`);
      } else {
        els.popStrokePath.removeAttribute('stroke-dasharray');
      }
    }
    if (els.popPen) {
      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
    }
  }

  function applyEraserConfig() {
    const tool = state.tools.eraser;
    if (!tool) return;
    if (typeof tool.setThickness === 'function') tool.setThickness(state.eraserConfig.thickness);
    const modeVal = typeof tool.getModeValue === 'function' ? tool.getModeValue() : null;
    if (modeVal && typeof modeVal.set === 'function') {
      modeVal.set(state.eraserConfig.mode);
    }
  }

  function applySelectConfig() {
    const tool = state.tools.select;
    if (!tool || !tool.modeValue || typeof tool.modeValue.set !== 'function') return;
    tool.modeValue.set(state.selectConfig.mode);
  }

  function applyTextConfig() {
    const tool = state.tools.text;
    if (!tool || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(state.textConfig.color, 1));
    if (typeof tool.setFontSize === 'function') tool.setFontSize(state.textConfig.size);
  }

  function syncUndoRedoButtons() {
    const hist = state.editor && state.editor.history;
    if (els.undoBtn) els.undoBtn.disabled = !(hist && hist.undoStackSize > 0);
    if (els.redoBtn) els.redoBtn.disabled = !(hist && hist.redoStackSize > 0);
    window.Undo?.notify?.('whiteboard');
  }

  function closeToolPopover() {
    state.openPopoverTool = null;
    if (els.toolPopover) els.toolPopover.hidden = true;
    if (els.canvasStage) els.canvasStage.classList.remove('has-popover');
  }

  function renderSwatchRow(container, swatches, activeHex, onPick, { allowCustom = true } = {}) {
    if (!container) return;
    container.innerHTML = '';
    const normActive = String(activeHex || '').toLowerCase();
    let matchedPreset = false;
    swatches.forEach((sw) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = sw.hex.toLowerCase() === normActive;
      if (isActive) matchedPreset = true;
      btn.className = `wb-swatch${isActive ? ' is-active' : ''}`;
      btn.style.backgroundColor = sw.hex;
      btn.style.setProperty('--swatch-ring', sw.hex);
      btn.setAttribute('data-tip', sw.name);
      btn.setAttribute('aria-label', sw.name);
      btn.addEventListener('click', () => onPick(sw.hex));
      container.appendChild(btn);
    });
    if (allowCustom) {
      const wrap = document.createElement('label');
      wrap.className = `wb-swatch-custom${!matchedPreset ? ' is-active' : ''}`;
      wrap.setAttribute('data-tip', '自定义颜色');
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = /^#[0-9a-f]{6}$/i.test(activeHex || '') ? activeHex : '#1e293b';
      picker.setAttribute('aria-label', '自定义颜色');
      picker.addEventListener('input', () => onPick(picker.value));
      wrap.appendChild(picker);
      container.appendChild(wrap);
    }
  }

  function syncPopoverContents(toolKey) {
    const panes = [els.popPen, els.popLaser, els.popSpace, els.popEraser, els.popSelect, els.popText];
    panes.forEach((p) => { if (p) p.hidden = true; });

    if (toolKey.startsWith('pen-')) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg || !els.popPen) return;
      els.popPen.hidden = false;
      const swatches = cfg.isHighlighter ? HIGHLIGHT_SWATCHES : INK_SWATCHES;
      renderSwatchRow(els.popColors, swatches, cfg.color, (hex) => {
        cfg.color = hex;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(toolKey);
      });
      els.popSizeSlider.max = String(cfg.max || 24);
      els.popSizeSlider.value = String(cfg.thickness);
      els.popSizeValue.textContent = `${cfg.thickness}px`;
      if (els.popStrokePath) {
        const strokePx = Math.max(1.4, Math.min(20, cfg.thickness * (cfg.isHighlighter ? 0.56 : 1.05)));
        const engine = window.WhiteboardInkEngine;
        const canPreviewNib = Boolean(
          !cfg.isHighlighter
          && !cfg.dashed
          && engine
          && typeof engine.computeWritingStrokeOutline === 'function'
          && typeof engine.outlineToSvgPathD === 'function'
        );
        if (canPreviewNib) {
          const demoSamples = [];
          for (let k = 0; k <= 24; k += 1) {
            const u = k / 24;
            const x = 14 + u * 192;
            const y = 14 + Math.sin(u * Math.PI * 2.15) * 5.2;
            const speedBoost = u > 0.72 ? 4 : 18;
            const w = strokePx * (0.86 + Math.sin(u * Math.PI) * 0.28);
            demoSamples.push({ x, y, width: w, time: k * speedBoost });
          }
          const demoOutline = engine.computeWritingStrokeOutline(demoSamples, {
            nib: cfg.nib || 'fountain',
            scale: 1,
            isFinal: true,
            pressureEnabled: Boolean(cfg.pressure),
          });
          const demoD = engine.outlineToSvgPathD(demoOutline);
          if (demoD) {
            els.popStrokePath.setAttribute('d', demoD);
            els.popStrokePath.setAttribute('fill', cfg.color);
            els.popStrokePath.setAttribute('fill-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
            els.popStrokePath.setAttribute('stroke', 'none');
            els.popStrokePath.removeAttribute('stroke-dasharray');
          }
        } else {
          els.popStrokePath.setAttribute('d', 'M12 16 C 58 6, 98 22, 148 12 S 188 10, 208 14');
          els.popStrokePath.setAttribute('fill', 'none');
          els.popStrokePath.setAttribute('stroke', cfg.color);
          els.popStrokePath.setAttribute('stroke-width', String(strokePx));
          els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
          if (cfg.dashed) {
            els.popStrokePath.setAttribute('stroke-dasharray', `${Math.max(7, strokePx * 2.5)} ${Math.max(5, strokePx * 1.8)}`);
          } else {
            els.popStrokePath.removeAttribute('stroke-dasharray');
          }
        }
      }

      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
      if (els.popNibRow) {
        els.popNibRow.hidden = Boolean(cfg.isHighlighter);
      }
      if (els.popNib) {
        const activeNib = cfg.nib || 'fountain';
        els.popNib.querySelectorAll('button[data-nib]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.nib === activeNib);
        });
      }
      if (els.popLineStyle) {
        els.popLineStyle.querySelectorAll('button[data-line-style]').forEach((btn) => {
          btn.classList.toggle('is-active', (btn.dataset.lineStyle === 'dashed') === Boolean(cfg.dashed));
        });
      }
      els.popShapes.querySelectorAll('button[data-shape]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.shape === cfg.shape);
      });
      if (els.popSolidShapes) {
        els.popSolidShapes.querySelectorAll('button[data-shape]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.shape === cfg.shape);
        });
      }
      if (els.popStabBtn) els.popStabBtn.setAttribute('aria-pressed', String(Boolean(cfg.stabilization)));
      if (els.popAutoShapeBtn) els.popAutoShapeBtn.setAttribute('aria-pressed', String(Boolean(cfg.autocorrect)));
      if (els.popScratchBtn) els.popScratchBtn.setAttribute('aria-pressed', String(Boolean(cfg.scratchErase)));
      if (els.popSnapBtn) els.popSnapBtn.setAttribute('aria-pressed', String(Boolean(cfg.snapAnchors)));
      if (els.popGridSnapBtn) els.popGridSnapBtn.setAttribute('aria-pressed', String(Boolean(state.gridSnap)));
      if (els.popPressureBtn) els.popPressureBtn.setAttribute('aria-pressed', String(Boolean(cfg.pressure)));
      if (els.popVelocityPressureBtn) {
        els.popVelocityPressureBtn.hidden = Boolean(cfg.isHighlighter);
        els.popVelocityPressureBtn.setAttribute('aria-pressed', String(Boolean(state.velocityPressure)));
      }
      if (els.popPressureCurveRow) {
        els.popPressureCurveRow.hidden = Boolean(cfg.isHighlighter || !cfg.pressure);
      }
      if (els.popPressureCurve) {
        els.popPressureCurve.querySelectorAll('button[data-pressure-curve]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.pressureCurve === state.pressureCurve);
        });
      }
      if (els.stylusStatusBar) {
        els.stylusStatusBar.hidden = Boolean(cfg.isHighlighter || !cfg.pressure);
        if (!els.stylusStatusBar.hidden) updateStylusStatusUi({ force: true });
      }
      if (els.popHoldDelayRow) els.popHoldDelayRow.hidden = !cfg.autocorrect;
      if (els.popHoldDelay) {
        els.popHoldDelay.querySelectorAll('button[data-hold-ms]').forEach((btn) => {
          btn.classList.toggle('is-active', Number(btn.dataset.holdMs) === state.holdDelayMs);
        });
      }
    } else if (toolKey === 'laser' && els.popLaser) {
      els.popLaser.hidden = false;
      if (els.popLaserMode) {
        els.popLaserMode.querySelectorAll('button[data-laser-mode]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.laserMode === state.laserConfig.mode);
        });
      }
      renderSwatchRow(els.popLaserColors, LASER_SWATCHES, state.laserConfig.color, (hex) => {
        state.laserConfig.color = hex;
        saveLaserConfig();
        syncPopoverContents('laser');
      }, { allowCustom: false });
    } else if (toolKey === 'space' && els.popSpace) {
      els.popSpace.hidden = false;
    } else if (toolKey === 'eraser' && els.popEraser) {
      els.popEraser.hidden = false;
      els.popEraserMode.querySelectorAll('button[data-eraser-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.eraserMode === state.eraserConfig.mode);
      });
      els.popEraserSlider.value = String(state.eraserConfig.thickness);
      els.popEraserValue.textContent = `${state.eraserConfig.thickness}px`;
    } else if (toolKey === 'select' && els.popSelect) {
      els.popSelect.hidden = false;
      els.popSelectMode.querySelectorAll('button[data-select-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.selectMode === state.selectConfig.mode);
      });
    } else if (toolKey === 'text' && els.popText) {
      els.popText.hidden = false;
      renderSwatchRow(els.popTextColors, INK_SWATCHES, state.textConfig.color, (hex) => {
        state.textConfig.color = hex;
        applyTextConfig();
        syncPopoverContents(toolKey);
      });
      els.popTextSizes.querySelectorAll('button[data-text-size]').forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.textSize) === state.textConfig.size);
      });
    }
  }

  function closeAidsMenu() {
    if (!els.aidsPopover || els.aidsPopover.hidden) return;
    els.aidsPopover.hidden = true;
    if (els.aidsMenuBtn) els.aidsMenuBtn.setAttribute('aria-expanded', 'false');
  }

  function syncAidsMenuIndicator() {
    const active = Boolean(
      state.activeTool === 'laser'
      || state.activeTool === 'space'
      || state.ruler?.visible
      || state.curtain?.visible,
    );
    if (els.aidsMenuBtn) els.aidsMenuBtn.classList.toggle('has-active-aid', active);
    if (els.aidsActiveDot) els.aidsActiveDot.hidden = !active;
  }

  function openToolPopover(toolKey, anchorBtn) {
    if (!els.toolPopover || !els.canvasStage) return;
    const supported = ['pen-0', 'pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser', 'space', 'eraser', 'select', 'text'];
    if (!supported.includes(toolKey)) {
      closeToolPopover();
      return;
    }
    const effectiveAnchor = (anchorBtn && els.aidsPopover && els.aidsPopover.contains(anchorBtn))
      ? (els.aidsMenuBtn || anchorBtn)
      : anchorBtn;
    closeAidsMenu();
    state.openPopoverTool = toolKey;
    syncPopoverContents(toolKey);
    els.toolPopover.hidden = false;
    els.canvasStage.classList.add('has-popover');

    // 紧贴点击图标的正下方对齐，且指向箭头精确对准按钮中心
    const stageRect = els.canvasStage.getBoundingClientRect();
    const btnRect = effectiveAnchor ? effectiveAnchor.getBoundingClientRect() : null;
    const popW = els.toolPopover.offsetWidth || 256;
    const anchorCenterX = btnRect
      ? (btnRect.left - stageRect.left) + (btnRect.width / 2)
      : stageRect.width / 2;
    let left = anchorCenterX - (popW / 2);
    left = Math.max(12, Math.min(stageRect.width - popW - 12, left));
    els.toolPopover.style.left = `${Math.round(left)}px`;
    if (els.popoverArrow) {
      const arrowLeft = Math.max(18, Math.min(popW - 18, anchorCenterX - left));
      els.popoverArrow.style.left = `${Math.round(arrowLeft)}px`;
    }
  }

  function selectTool(toolKey, { togglePopover = false, anchorBtn = null, temporary = false, persistPen = true, announce = false } = {}) {
    const wasActive = state.activeTool === toolKey;
    state.activeTool = toolKey;
    if (!temporary && isPenCycleTool(toolKey)) {
      state.lastPenTool = toolKey;
      if (persistPen) writePref(STORAGE_KEYS.activePenTool, toolKey);
    }
    syncCanvasStageCursorAttr();
    syncCurrentPenUI();
    syncAidsMenuIndicator();
    if (announce) announceToolChange(toolKey);
    if (els.toolDock) {
      els.toolDock.querySelectorAll('button[data-tool]').forEach((btn) => {
        const active = btn.dataset.tool === toolKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    const isLaser = toolKey === 'laser';
    const isSpace = toolKey === 'space';

    if (els.laserCanvas) {
      els.laserCanvas.classList.toggle('is-interactive', isLaser);
      if (!isLaser) {
        state.laserState.pointerDown = false;
        state.laserState.hoverPt = null;
        state.laserState.activeLinger = null;
      } else {
        ensureLaserLoop();
      }
    }
    syncInsertSpaceOverlay(isSpace);

    if (!isLaser && !isSpace) {
      let target = null;
      if (toolKey.startsWith('pen-')) target = state.tools.pens[Number(toolKey.slice(4))];
      else if (toolKey === 'eraser') target = state.tools.eraser;
      else if (toolKey === 'select') target = state.tools.select;
      else if (toolKey === 'text') target = state.tools.text;
      else if (toolKey === 'pan') target = state.tools.pan;

      if (target && typeof target.setEnabled === 'function') {
        target.setEnabled(true);
      }
    }

    if (toolKey !== 'select') {
      hideLassoMagicBar();
    } else {
      setTimeout(() => syncLassoMagicBar(), 20);
    }
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
    if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();

    if (togglePopover && wasActive) {
      if (state.openPopoverTool === toolKey) closeToolPopover();
      else openToolPopover(toolKey, anchorBtn);
    } else {
      closeToolPopover();
    }
  }

  function clearCurrentCanvas() {
    if (!state.editor || !window.jsdraw || !window.jsdraw.Erase) return;
    const elements = typeof state.editor.image?.getAllElements === 'function'
      ? state.editor.image.getAllElements()
      : [];
    if (!elements.length) {
      showToast('当前画布已经是空白的', 'info', 1800);
      closeToolPopover();
      return;
    }
    state.editor.dispatch(new window.jsdraw.Erase(elements));
    state.shapeAnchorMap.clear();
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof clearCanvasImageOverlay === 'function') clearCanvasImageOverlay();
    if (typeof hideCardFigBar === 'function') hideCardFigBar();
    if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (state.dismissedAxesPairs) state.dismissedAxesPairs.clear();
    hideSnapPill();
    hideLassoMagicBar();
    closeToolPopover();
    showToast('已清空当前页（按 Ctrl+Z 可撤销）', 'info', 2400);
  }

  // ------------------------- OneNote 级智能图形 / 划拉擦除 / 磁吸 / 激光笔 / 教具引擎 -------------------------

  function collectCanvasAnchorsInScreenSpace(excludeId = null) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!editor?.image || !editor?.viewport || !jd?.Vec2) return [];
    const vp = editor.viewport;
    const visible = vp.visibleRect;
    const elems = typeof editor.image.getElementsIntersectingRegion === 'function' && visible
      ? editor.image.getElementsIntersectingRegion(visible)
      : (typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : []);
    const out = [];
    const seen = new Set();
    const pushPt = (canvasPt, kind) => {
      if (!canvasPt || !Number.isFinite(canvasPt.x) || !Number.isFinite(canvasPt.y)) return;
      const sp = vp.canvasToScreen(jd.Vec2.of(canvasPt.x, canvasPt.y));
      const key = `${Math.round(sp.x / 4)}:${Math.round(sp.y / 4)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ x: sp.x, y: sp.y, kind });
    };

    for (let i = 0; i < elems.length; i += 1) {
      const el = elems[i];
      if (!el || (excludeId && el.getId?.() === excludeId)) continue;
      if (typeof el.isBackground === 'function' && el.isBackground()) continue;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) continue;
      const elId = typeof el.getId === 'function' ? el.getId() : null;
      if (elId && state.shapeAnchorMap.has(elId)) {
        const stored = state.shapeAnchorMap.get(elId);
        for (let j = 0; j < stored.length; j += 1) pushPt(stored[j], stored[j].kind || 'vertex');
        continue;
      }
      // 对于从 SVG 载入或普通手写笔迹，提取起止端点便于辅助线对齐
      if (Array.isArray(el.parts) && el.parts.length > 0 && el.parts.length <= 16) {
        const firstPart = el.parts[0];
        const lastPart = el.parts[el.parts.length - 1];
        if (firstPart?.startPoint) pushPt(firstPart.startPoint, 'endpoint');
        const cmds = lastPart?.commands;
        if (Array.isArray(cmds) && cmds.length > 0) {
          const tail = cmds[cmds.length - 1];
          const tailPt = tail?.endPoint || tail?.point || null;
          if (tailPt) pushPt(tailPt, 'endpoint');
        }
      }
    }
    return out;
  }

  function setInputMode(mode) {
    const next = mode === 'pen' ? 'pen' : 'mouse';
    if (state.inputMode === next) return;
    state.inputMode = next;
    if (els.canvasStage) els.canvasStage.dataset.inputMode = next;
    if (document.documentElement?.dataset) document.documentElement.dataset.wbInputMode = next;
    if (next === 'pen' && state.activeImageOverlay?.subtle && !state.activeImageOverlay?.showPill) {
      clearCanvasImageOverlay();
    }
  }

  // #155：端点吸附自动合并为共享顶点，联动拖拽与显式 [分解]
  function sharedEndpointKey(elementId, handleId) {
    return `${elementId}:${handleId}`;
  }

  function sharedPairKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  function isSharedPairIgnored(keyA, keyB) {
    const now = Date.now();
    const key = sharedPairKey(keyA, keyB);
    const until = state.splitIgnorePairs.get(key);
    if (!until) return false;
    if (until <= now) {
      state.splitIgnorePairs.delete(key);
      return false;
    }
    return true;
  }

  function rebuildLineEntryGeometry(entry, nextShape) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry?.element || !nextShape || !editor?.viewport || !jd || !engine) return null;
    const subpaths = engine.buildShapeSubpaths(nextShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return null;
    attachParametricMetadata(rebuilt, nextShape);
    return rebuilt;
  }

  function pruneStaleSharedNodes() {
    const liveIds = new Set(Array.from(state.snappedShapeMap.keys()));
    for (const [nodeId, node] of state.sharedNodes.entries()) {
      node.members = node.members.filter((m) => liveIds.has(m.elementId));
      if (node.members.length < 2) {
        node.members.forEach((m) => {
          state.sharedNodeByEndpoint.delete(sharedEndpointKey(m.elementId, m.handleId));
        });
        state.sharedNodes.delete(nodeId);
        if (state.selectedSharedNodeId === nodeId) {
          state.selectedSharedNodeId = null;
          hideSharedNodeSplitPill();
        }
      }
    }
  }

  function mergeLineEndpointsIntoSharedNodes(entry) {
    const elId = entry?.element?.getId?.();
    const shape = entry?.shapeScreen;
    if (!elId || !shape || (shape.kind !== 'line' && shape.kind !== 'arrow')) return;
    if (!shape.start || !shape.end) return;
    pruneStaleSharedNodes();
    const TOL = 10;
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    let mergedAny = false;
    for (const handleId of ['start', 'end']) {
      const pt = shape[handleId];
      const selfKey = sharedEndpointKey(elId, handleId);
      if (state.sharedNodeByEndpoint.has(selfKey)) continue;
      let targetNode = null;
      let bestDist = TOL;
      for (const other of state.snappedShapeMap.values()) {
        const otherId = other?.element?.getId?.();
        const os = other?.shapeScreen;
        if (!otherId || otherId === elId || !os || (os.kind !== 'line' && os.kind !== 'arrow')) continue;
        if (!os.start || !os.end) continue;
        for (const otherHandle of ['start', 'end']) {
          const otherKey = sharedEndpointKey(otherId, otherHandle);
          if (isSharedPairIgnored(selfKey, otherKey)) continue;
          const opt = os[otherHandle];
          const d = Math.hypot(pt.x - opt.x, pt.y - opt.y);
          if (d <= bestDist) {
            bestDist = d;
            const existingNodeId = state.sharedNodeByEndpoint.get(otherKey);
            if (existingNodeId && state.sharedNodes.has(existingNodeId)) {
              targetNode = state.sharedNodes.get(existingNodeId);
            } else {
              const newId = `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
              targetNode = {
                id: newId,
                x: opt.x,
                y: opt.y,
                members: [{ elementId: otherId, handleId: otherHandle }],
              };
              state.sharedNodes.set(newId, targetNode);
              state.sharedNodeByEndpoint.set(otherKey, newId);
            }
          }
        }
      }
      if (targetNode) {
        if (!targetNode.members.some((m) => m.elementId === elId && m.handleId === handleId)) {
          targetNode.members.push({ elementId: elId, handleId });
        }
        state.sharedNodeByEndpoint.set(selfKey, targetNode.id);
        shape[handleId] = { x: targetNode.x, y: targetNode.y };
        mergedAny = true;
        if (vp && jd?.Vec2) {
          const sp = vp.canvasToScreen(jd.Vec2.of(targetNode.x, targetNode.y));
          showActiveSnapRing({ x: sp.x, y: sp.y });
          triggerFxRipple(sp.x, sp.y, '#374151');
        }
      }
    }
    if (mergedAny && typeof entry.element === 'object' && state.editor?.image) {
      if (Array.isArray(shape.anchors)) state.shapeAnchorMap.set(elId, shape.anchors);
    }
  }

  function hideSharedNodeSplitPill() {
    const pill = els.canvasStage?.querySelector?.('.wb-shared-node-pill');
    if (pill) pill.remove();
  }

  function showSharedNodeSplitPill(nodeId) {
    hideSharedNodeSplitPill();
    const node = state.sharedNodes.get(nodeId);
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!node || !els.canvasStage || !vp || !jd?.Vec2) return;
    const sp = vp.canvasToScreen(jd.Vec2.of(node.x, node.y));
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'wb-shared-node-pill';
    pill.textContent = '分解';
    pill.style.left = `${Math.max(12, sp.x)}px`;
    pill.style.top = `${Math.max(16, sp.y - 26)}px`;
    pill.addEventListener('pointerdown', (e) => e.stopPropagation());
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      splitSharedNode(nodeId);
    });
    els.canvasStage.appendChild(pill);
  }

  function splitSharedNode(nodeId) {
    const node = state.sharedNodes.get(nodeId);
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!node || !editor?.image || !jd || !engine) return;
    const expiresAt = Date.now() + 5000;
    const memberKeys = node.members.map((m) => sharedEndpointKey(m.elementId, m.handleId));
    for (let i = 0; i < memberKeys.length; i += 1) {
      for (let j = i + 1; j < memberKeys.length; j += 1) {
        state.splitIgnorePairs.set(sharedPairKey(memberKeys[i], memberKeys[j]), expiresAt);
      }
    }
    const cmds = [];
    const replacements = [];
    node.members.forEach((m) => {
      state.sharedNodeByEndpoint.delete(sharedEndpointKey(m.elementId, m.handleId));
      const entry = state.snappedShapeMap.get(m.elementId);
      if (!entry?.element || !entry.shapeScreen) return;
      const nextShape = engine.cloneShape(entry.shapeScreen);
      const other = m.handleId === 'start' ? nextShape.end : nextShape.start;
      const cur = nextShape[m.handleId];
      if (!other || !cur) return;
      const dx = other.x - cur.x;
      const dy = other.y - cur.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      nextShape[m.handleId] = { x: cur.x + (dx / len) * 5, y: cur.y + (dy / len) * 5 };
      const rebuilt = rebuildLineEntryGeometry(entry, nextShape);
      if (!rebuilt) return;
      cmds.push(new jd.Erase([entry.element]));
      cmds.push(jd.EditorImage.addComponent(rebuilt, true));
      replacements.push({ oldId: m.elementId, entry, rebuilt, nextShape });
    });
    state.sharedNodes.delete(nodeId);
    state.selectedSharedNodeId = null;
    hideSharedNodeSplitPill();
    if (cmds.length) {
      editor.dispatch(jd.uniteCommands(cmds));
      replacements.forEach(({ oldId, entry, rebuilt, nextShape }) => {
        state.shapeAnchorMap.delete(oldId);
        state.snappedShapeMap.delete(oldId);
        const nextEntry = {
          ...entry,
          element: rebuilt,
          shapeScreen: nextShape,
          lastBBox: snapshotElementBBox(rebuilt),
          createdAt: Date.now(),
        };
        const newId = rebuilt.getId?.();
        if (newId) {
          state.snappedShapeMap.set(newId, nextEntry);
          if (Array.isArray(nextShape.anchors)) state.shapeAnchorMap.set(newId, nextShape.anchors);
        }
      });
    }
    showToast('已分解共享顶点（5 秒内不自动回粘）', 'info', 2000);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function hitSharedNodeAtClient(clientX, clientY) {
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!vp || !jd?.Vec2 || !state.sharedNodes.size) return null;
    const screenPt = getCanvasHitPointFromClient(clientX, clientY);
    if (!screenPt) return null;
    let best = null;
    let bestDist = 14;
    for (const node of state.sharedNodes.values()) {
      const sp = vp.canvasToScreen(jd.Vec2.of(node.x, node.y));
      const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
      if (d <= bestDist) {
        bestDist = d;
        best = node;
      }
    }
    return best;
  }

  function showActiveSnapRing(screenPt) {
    state.activeSnapRing = screenPt ? { x: screenPt.x, y: screenPt.y, at: performance.now() } : null;
    if (screenPt) ensureLaserLoop();
  }

  function triggerFxRipple(screenX, screenY, color = '#157a5e') {
    state.fxParticles.push({
      kind: 'ripple',
      x: screenX,
      y: screenY,
      color,
      bornAt: performance.now(),
      duration: 460,
    });
    ensureLaserLoop();
  }

  function triggerEraseDissolveFx(bbox) {
    if (!bbox) return;
    const now = performance.now();
    const count = 14;
    for (let i = 0; i < count; i += 1) {
      const x = bbox.minX + Math.random() * Math.max(12, bbox.width);
      const y = bbox.minY + Math.random() * Math.max(12, bbox.height);
      const ang = Math.random() * Math.PI * 2;
      const spd = 18 + Math.random() * 44;
      state.fxParticles.push({
        kind: 'crumb',
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 16,
        r: 2 + Math.random() * 2.5,
        bornAt: now,
        duration: 420 + Math.random() * 180,
      });
    }
    ensureLaserLoop();
  }

  function snapshotElementBBox(el) {
    const b = el?.getBBox?.();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return null;
    return { x: b.x, y: b.y, w: b.w, h: b.h };
  }

  function translateShapeGeometry(shape, dx, dy) {
    if (!shape || (!dx && !dy)) return shape;
    const shiftPt = (p) => (p ? { ...p, x: p.x + dx, y: p.y + dy } : p);
    if (shape.start) shape.start = shiftPt(shape.start);
    if (shape.end) shape.end = shiftPt(shape.end);
    if (typeof shape.cx === 'number') shape.cx += dx;
    if (typeof shape.cy === 'number') shape.cy += dy;
    if (typeof shape.x === 'number') shape.x += dx;
    if (typeof shape.y === 'number') shape.y += dy;
    if (shape.center) shape.center = shiftPt(shape.center);
    if (shape.apex) shape.apex = shiftPt(shape.apex);
    if (shape.lastCircle) {
      shape.lastCircle = { ...shape.lastCircle, cx: shape.lastCircle.cx + dx, cy: shape.lastCircle.cy + dy };
    }
    if (shape.rightAngleMark && shape.rightAngleMark.vertex) {
      shape.rightAngleMark = { ...shape.rightAngleMark, vertex: shiftPt(shape.rightAngleMark.vertex) };
    }
    if (Array.isArray(shape.base)) shape.base = shape.base.map(shiftPt);
    if (Array.isArray(shape.vertices)) shape.vertices = shape.vertices.map(shiftPt);
    if (Array.isArray(shape.segments)) shape.segments = shape.segments.map((seg) => seg.map(shiftPt));
    if (Array.isArray(shape.anchors)) shape.anchors = shape.anchors.map(shiftPt);
    if (Array.isArray(shape.alternatives)) shape.alternatives.forEach((alt) => translateShapeGeometry(alt, dx, dy));
    if (shape.origin) shape.origin = shiftPt(shape.origin);
    if (typeof shape.minX === 'number') shape.minX += dx;
    if (typeof shape.maxX === 'number') shape.maxX += dx;
    if (typeof shape.minY === 'number') shape.minY += dy;
    if (typeof shape.maxY === 'number') shape.maxY += dy;
    return shape;
  }

  function attachParametricMetadata(element, shape) {
    const engine = window.WhiteboardInkEngine;
    if (!element || !shape || !engine || typeof engine.serializeParametricShape !== 'function') return;
    const json = engine.serializeParametricShape(shape);
    if (!json) return;
    if (typeof element.getLoadSaveData === 'function' && typeof element.attachLoadSaveData === 'function') {
      const store = element.getLoadSaveData();
      if (store && Array.isArray(store.svgAttrs)) {
        const existing = store.svgAttrs.find((pair) => Array.isArray(pair) && pair[0] === 'data-wb-shape');
        if (existing) {
          existing[1] = json;
          return;
        }
      }
      element.attachLoadSaveData('svgAttrs', ['data-wb-shape', json]);
    }
  }

  function restoreParametricShapesFromSvg(svgText, editor) {
    const engine = window.WhiteboardInkEngine;
    if (!svgText || !editor?.image || !engine || typeof engine.deserializeParametricShape !== 'function') return 0;
    if (typeof DOMParser !== 'function') return 0;
    let doc;
    try {
      doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    } catch (_) {
      return 0;
    }
    const taggedPaths = Array.from(doc.querySelectorAll('path[data-wb-shape]'));
    if (!taggedPaths.length) return 0;
    const allElements = editor.image.getAllElements?.() || [];
    const strokes = allElements.filter((el) => el && typeof el.getParts === 'function' && !isQuestionCardComponent(el));
    if (!strokes.length) return 0;

    const usedStrokes = new Set();
    let restored = 0;
    for (let i = 0; i < taggedPaths.length; i += 1) {
      const raw = taggedPaths[i].getAttribute('data-wb-shape');
      const shape = engine.deserializeParametricShape(raw);
      if (!shape) continue;
      const solidSubpaths = engine.buildShapeSubpaths({ ...shape, dashed: false, dashedBackHalf: false });
      const pts = [];
      solidSubpaths.forEach((sp) => (sp.points || []).forEach((p) => pts.push(p)));
      if (!pts.length) continue;
      const expectedBox = engine.bboxOfPoints(pts);

      let bestStroke = null;
      let bestScore = Infinity;
      for (let j = 0; j < strokes.length; j += 1) {
        const st = strokes[j];
        if (usedStrokes.has(st)) continue;
        const b = st.getBBox?.();
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
        const dx = Math.abs(b.x - expectedBox.minX) + Math.abs((b.x + b.w) - expectedBox.maxX);
        const dy = Math.abs(b.y - expectedBox.minY) + Math.abs((b.y + b.h) - expectedBox.maxY);
        const score = dx + dy;
        if (score < bestScore) {
          bestScore = score;
          bestStroke = st;
        }
      }
      if (!bestStroke || bestScore > 28) continue;
      usedStrokes.add(bestStroke);
      const firstPart = bestStroke.getParts?.()[0];
      const strokeColor = firstPart?.style?.stroke?.color || firstPart?.style?.fill || hexToColor4('#1c242b', 1);
      const strokeWidth = Math.max(0.8, Number(firstPart?.style?.stroke?.width) || 3);
      registerSnappedShape({
        element: bestStroke,
        rawStroke: null,
        shapeScreen: shape,
        color: strokeColor,
        widthCanvas: strokeWidth,
        dashLen: 12,
        gapLen: 8,
      });
      if (Array.isArray(shape.anchors) && typeof bestStroke.getId === 'function') {
        state.shapeAnchorMap.set(bestStroke.getId(), shape.anchors);
      }
      restored += 1;
    }
    return restored;
  }

  function registerSnappedShape(entry) {
    const elId = entry?.element?.getId?.();
    if (!elId || !entry.shapeScreen) return null;
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(entry.element, entry.shapeScreen);
    }
    entry.lastBBox = snapshotElementBBox(entry.element);
    entry.createdAt = entry.createdAt || Date.now();
    state.snappedShapeMap.set(elId, entry);
    // 防止超长会话累积过多已删除的旧记录
    if (state.snappedShapeMap.size > 240) {
      const liveSet = new Set(state.editor?.image?.getAllElements?.() || []);
      for (const [key, item] of state.snappedShapeMap.entries()) {
        if (state.snappedShapeMap.size <= 180) break;
        if (!liveSet.has(item.element)) state.snappedShapeMap.delete(key);
      }
    }
    if (typeof mergeLineEndpointsIntoSharedNodes === 'function') {
      mergeLineEndpointsIntoSharedNodes(entry);
    }
    return entry;
  }

  function tryUpgradeToInscribedPolygon(newLineEntry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (
      !newLineEntry?.element ||
      newLineEntry.shapeScreen?.kind !== 'line' ||
      !editor?.image ||
      !editor?.viewport ||
      !jd ||
      !engine ||
      typeof engine.detectInscribedPolygonOnCircle !== 'function'
    ) {
      return null;
    }
    const liveSet = new Set(editor.image.getAllElements?.() || []);
    const liveCircles = [];
    const liveLines = [];
    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element) || !entry.shapeScreen) continue;
      syncSnappedEntryGeometry(entry);
      if (entry.shapeScreen.kind === 'circle') liveCircles.push(entry);
      else if (entry.shapeScreen.kind === 'line' && entry !== newLineEntry) {
        liveLines.push({ id: entry.element.getId(), entry, shape: entry.shapeScreen });
      }
    }
    if (!liveCircles.length || liveLines.length < 2) return null;
    liveLines.push({ id: newLineEntry.element.getId(), entry: newLineEntry, shape: newLineEntry.shapeScreen });

    const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const tolCanvas = 12 / scale;
    for (let i = liveCircles.length - 1; i >= 0; i -= 1) {
      const circleEntry = liveCircles[i];
      const detected = engine.detectInscribedPolygonOnCircle(circleEntry.shapeScreen, liveLines, tolCanvas);
      if (!detected || !detected.shape || !Array.isArray(detected.consumedItems) || detected.consumedItems.length < 3) {
        continue;
      }
      const consumedEntries = detected.consumedItems.map((it) => it.entry).filter(Boolean);
      const consumedElements = consumedEntries.map((e) => e.element).filter((el) => liveSet.has(el));
      if (consumedElements.length < 3) continue;

      const subpaths = engine.buildShapeSubpaths(detected.shape, {
        dashLen: newLineEntry.dashLen || 12 / scale,
        gapLen: newLineEntry.gapLen || 8 / scale,
      });
      const polyStroke = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
        color: newLineEntry.color,
        widthCanvas: newLineEntry.widthCanvas,
        isScreenSpace: false,
      });
      if (!polyStroke) continue;
      attachParametricMetadata(polyStroke, detected.shape);

      const cmd = jd.uniteCommands([
        new jd.Erase(consumedElements),
        jd.EditorImage.addComponent(polyStroke, true),
      ]);
      editor.dispatch(cmd);
      consumedElements.forEach((el) => {
        const cid = el.getId?.();
        if (cid) {
          state.shapeAnchorMap.delete(cid);
          state.snappedShapeMap.delete(cid);
        }
      });
      const polyEntry = registerSnappedShape({
        element: polyStroke,
        rawStroke: null,
        rawElements: consumedElements,
        shapeScreen: detected.shape,
        color: newLineEntry.color,
        widthCanvas: newLineEntry.widthCanvas,
        dashLen: newLineEntry.dashLen || 12 / scale,
        gapLen: newLineEntry.gapLen || 8 / scale,
      });
      if (polyEntry && Array.isArray(detected.shape.anchors)) {
        state.shapeAnchorMap.set(polyStroke.getId(), detected.shape.anchors);
      }
      state.activeParamShapeEntry = polyEntry;
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(`已识别为${detected.shape.label}（可拖动顶点沿圆周滑动 · Ctrl+Z 改回自由画）`, 'info', 2800);
      return polyEntry;
    }
    return null;
  }

  function getActiveParametricShapeEntry() {
    const entry = state.activeParamShapeEntry || state.lastSnappedEntry;
    if (!entry?.element || !entry.shapeScreen) return null;
    const liveElems = state.editor?.image?.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) {
      if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = null;
      return null;
    }
    syncSnappedEntryGeometry(entry);
    return entry;
  }

  function hitParametricHandleAtClient(clientX, clientY) {
    const entry = getActiveParametricShapeEntry();
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry || !editor?.viewport || !jd?.Vec2 || !engine?.getParametricHandles) return null;
    const screenPt = getCanvasHitPointFromClient(clientX, clientY);
    if (!screenPt) return null;
    const handles = engine.getParametricHandles(entry.shapeScreen);
    if (!handles.length) return null;
    let best = null;
    let bestDist = 13;
    for (let i = 0; i < handles.length; i += 1) {
      const h = handles[i];
      const sp = editor.viewport.canvasToScreen(jd.Vec2.of(h.x, h.y));
      const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
      if (d <= bestDist) {
        bestDist = d;
        best = { entry, handle: h, dist: d };
      }
    }
    return best;
  }

  function beginParametricHandleDrag(evt, entry, handle) {
    state.paramHandleDrag = {
      active: true,
      entry,
      handleId: handle.id,
      pointerId: evt.pointerId,
      previewShape: window.WhiteboardInkEngine.cloneShape(entry.shapeScreen),
      hint: '',
      degenerate: false,
      moved: false,
    };
    state.activeParamShapeEntry = entry;
    hideSnapPill();
    els.canvasStage?.classList.add('is-param-handle-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function updateParametricHandleDrag(evt) {
    const drag = state.paramHandleDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!drag?.active || !drag.entry || !editor?.viewport || !jd?.Vec2 || !engine?.applyParametricHandleDrag) return;
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return;
    const canvasVec = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const res = engine.applyParametricHandleDrag(
      drag.entry.shapeScreen,
      drag.handleId,
      { x: canvasVec.x, y: canvasVec.y },
      {
        shiftKey: Boolean(evt.shiftKey || state.keyHold.shift),
        altKey: Boolean(evt.altKey || state.keyHold.alt),
        gridStep: getGridSnapStepCanvas(editor.viewport),
      },
    );
    drag.previewShape = res.shape;
    drag.hint = res.hint || '';
    drag.degenerate = Boolean(res.degenerate);
    drag.detached = Boolean(res.detached);
    drag.moved = true;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function cancelParametricHandleDrag() {
    if (!state.paramHandleDrag?.active) return;
    state.paramHandleDrag.active = false;
    state.paramHandleDrag.entry = null;
    state.paramHandleDrag.previewShape = null;
    state.paramHandleDrag.pointerId = null;
    els.canvasStage?.classList.remove('is-param-handle-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function finishParametricHandleDrag() {
    const drag = state.paramHandleDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!drag?.active) return;
    const { entry, previewShape, hint, degenerate, detached, moved } = drag;
    cancelParametricHandleDrag();
    if (!moved || !entry?.element || !previewShape || !editor?.image || !jd || !engine) return;
    if (degenerate) {
      showToast('顶点接近重合或共线退化，已取消本次变形', 'info', 2000);
      return;
    }
    const subpaths = engine.buildShapeSubpaths(previewShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return;
    attachParametricMetadata(rebuilt, previewShape);
    const oldId = entry.element.getId?.();
    const sharedNodeId = oldId ? state.sharedNodeByEndpoint.get(sharedEndpointKey(oldId, drag.handleId)) : null;
    const sharedNode = sharedNodeId ? state.sharedNodes.get(sharedNodeId) : null;
    const cmds = [
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ];
    const linkedUpdates = [];
    if (sharedNode && previewShape[drag.handleId]) {
      const targetPt = previewShape[drag.handleId];
      sharedNode.x = targetPt.x;
      sharedNode.y = targetPt.y;
      sharedNode.members.forEach((m) => {
        if (m.elementId === oldId && m.handleId === drag.handleId) return;
        const linked = state.snappedShapeMap.get(m.elementId);
        if (!linked?.element || !linked.shapeScreen) return;
        const linkedNext = engine.cloneShape(linked.shapeScreen);
        linkedNext[m.handleId] = { x: targetPt.x, y: targetPt.y };
        const linkedRebuilt = rebuildLineEntryGeometry(linked, linkedNext);
        if (!linkedRebuilt) return;
        cmds.push(new jd.Erase([linked.element]));
        cmds.push(jd.EditorImage.addComponent(linkedRebuilt, true));
        linkedUpdates.push({ member: m, oldId: m.elementId, entry: linked, rebuilt: linkedRebuilt, shape: linkedNext });
      });
    }
    const cmd = jd.uniteCommands(cmds);
    editor.dispatch(cmd);
    if (oldId) {
      state.shapeAnchorMap.delete(oldId);
      state.snappedShapeMap.delete(oldId);
    }
    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: previewShape,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    const newId = rebuilt.getId?.();
    if (newId) {
      state.snappedShapeMap.set(newId, nextEntry);
      if (Array.isArray(previewShape.anchors)) {
        state.shapeAnchorMap.set(newId, previewShape.anchors);
      }
      if (sharedNode) {
        state.sharedNodeByEndpoint.delete(sharedEndpointKey(oldId, drag.handleId));
        const selfMember = sharedNode.members.find((m) => m.elementId === oldId && m.handleId === drag.handleId);
        if (selfMember) selfMember.elementId = newId;
        state.sharedNodeByEndpoint.set(sharedEndpointKey(newId, drag.handleId), sharedNode.id);
      }
    }
    linkedUpdates.forEach(({ member, oldId: lOldId, entry: lEntry, rebuilt: lRebuilt, shape: lShape }) => {
      state.shapeAnchorMap.delete(lOldId);
      state.snappedShapeMap.delete(lOldId);
      const lNewId = lRebuilt.getId?.();
      if (lNewId) {
        state.snappedShapeMap.set(lNewId, {
          ...lEntry,
          element: lRebuilt,
          shapeScreen: lShape,
          lastBBox: snapshotElementBBox(lRebuilt),
          createdAt: Date.now(),
        });
        if (Array.isArray(lShape.anchors)) state.shapeAnchorMap.set(lNewId, lShape.anchors);
        state.sharedNodeByEndpoint.delete(sharedEndpointKey(lOldId, member.handleId));
        member.elementId = lNewId;
        state.sharedNodeByEndpoint.set(sharedEndpointKey(lNewId, member.handleId), sharedNode.id);
      }
    });
    state.activeParamShapeEntry = nextEntry;
    if (detached) {
      showToast(`已脱离圆约束，转为自由${previewShape.label || '多边形'}（Ctrl+Z 可撤销）`, 'info', 2200);
    } else if (hint) {
      showToast(`${hint}（Ctrl+Z 可撤销）`, 'info', 1800);
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function syncSnappedEntryGeometry(entry) {
    if (!entry?.element || !entry.shapeScreen) return;
    const curBBox = snapshotElementBBox(entry.element);
    if (!curBBox) return;
    if (entry.lastBBox) {
      const dx = curBBox.x - entry.lastBBox.x;
      const dy = curBBox.y - entry.lastBBox.y;
      const dw = Math.abs(curBBox.w - entry.lastBBox.w);
      const dh = Math.abs(curBBox.h - entry.lastBBox.h);
      if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && dw < 2 && dh < 2) {
        translateShapeGeometry(entry.shapeScreen, dx, dy);
        if (typeof attachParametricMetadata === 'function') {
          attachParametricMetadata(entry.element, entry.shapeScreen);
        }
        const elId = entry.element.getId?.();
        if (elId && state.shapeAnchorMap.has(elId)) {
          state.shapeAnchorMap.set(
            elId,
            state.shapeAnchorMap.get(elId).map((a) => ({ ...a, x: a.x + dx, y: a.y + dy })),
          );
        }
      }
    }
    entry.lastBBox = curBBox;
  }

  function pointToCanvasSegmentDist(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
    return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
  }

  function distanceToShapeCanvas(ptCanvas, shapeCanvas, engine) {
    if (!ptCanvas || !shapeCanvas || !engine) return Infinity;
    // 命测时按实线路径计算，确保右键点在虚线间隙上也能稳定命中
    const solidShape = { ...shapeCanvas, dashed: false, dashedBackHalf: false };
    const subpaths = engine.buildShapeSubpaths(solidShape);
    let best = Infinity;
    for (let i = 0; i < subpaths.length; i += 1) {
      const pts = subpaths[i]?.points;
      if (!Array.isArray(pts) || pts.length < 2) continue;
      for (let j = 1; j < pts.length; j += 1) {
        const d = pointToCanvasSegmentDist(ptCanvas.x, ptCanvas.y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y);
        if (d < best) best = d;
      }
    }
    return best;
  }

  function isPointInsideClosedShape(ptCanvas, shapeCanvas) {
    if (!ptCanvas || !shapeCanvas) return false;
    if (shapeCanvas.kind === 'circle' || shapeCanvas.kind === 'ellipse') {
      const rx = Math.max(1e-6, Number(shapeCanvas.rx) || 0);
      const ry = Math.max(1e-6, Number(shapeCanvas.ry) || 0);
      const dx = ptCanvas.x - shapeCanvas.cx;
      const dy = ptCanvas.y - shapeCanvas.cy;
      const rot = -(Number(shapeCanvas.rotation) || 0);
      const lx = dx * Math.cos(rot) - dy * Math.sin(rot);
      const ly = dx * Math.sin(rot) + dy * Math.cos(rot);
      return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
    }
    if (!shapeCanvas.open && shapeCanvas.kind !== 'check' && shapeCanvas.kind !== 'cross' && Array.isArray(shapeCanvas.vertices) && shapeCanvas.vertices.length >= 3) {
      const verts = shapeCanvas.vertices;
      let inside = false;
      for (let i = 0, j = verts.length - 1; i < verts.length; j = i, i += 1) {
        const xi = verts[i].x;
        const yi = verts[i].y;
        const xj = verts[j].x;
        const yj = verts[j].y;
        const intersect = ((yi > ptCanvas.y) !== (yj > ptCanvas.y))
          && (ptCanvas.x < ((xj - xi) * (ptCanvas.y - yi)) / ((yj - yi) || 1e-9) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    }
    return false;
  }

  function extractPartPointsCanvas(part) {
    const pts = [];
    const pushPt = (p) => {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        pts.push({ x: p.x, y: p.y });
      }
    };
    if (part?.startPoint) pushPt(part.startPoint);
    const cmds = Array.isArray(part?.commands) ? part.commands : [];
    for (let i = 0; i < cmds.length; i += 1) {
      const cmd = cmds[i];
      if (!cmd) continue;
      if (cmd.controlPoint) pushPt(cmd.controlPoint);
      if (cmd.controlPoint1) pushPt(cmd.controlPoint1);
      if (cmd.controlPoint2) pushPt(cmd.controlPoint2);
      if (cmd.point) pushPt(cmd.point);
      else if (cmd.endPoint) pushPt(cmd.endPoint);
    }
    if (pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-4) {
      pts.pop();
    }
    return pts;
  }

  function inferStraightLineEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const baseHitTolCanvas = 24 / scale;
    if (
      canvasPt.x < bbox.x - baseHitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + baseHitTolCanvas ||
      canvasPt.y < bbox.y - baseHitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + baseHitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || !parts.length || parts.length > 120) return null;

    const fitCanvasPointsAsLine = (pts) => {
      if (!pts || pts.length < 2) return null;
      let mx = 0;
      let my = 0;
      for (let i = 0; i < pts.length; i += 1) {
        mx += pts[i].x;
        my += pts[i].y;
      }
      mx /= pts.length;
      my /= pts.length;
      let cxx = 0;
      let cyy = 0;
      let cxy = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const dx = pts[i].x - mx;
        const dy = pts[i].y - my;
        cxx += dx * dx;
        cyy += dy * dy;
        cxy += dx * dy;
      }
      const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const nx = -uy;
      const ny = ux;

      let minT = Infinity;
      let maxT = -Infinity;
      let maxPerp = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const dx = pts[i].x - mx;
        const dy = pts[i].y - my;
        const t = dx * ux + dy * uy;
        const p = Math.abs(dx * nx + dy * ny);
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
        if (p > maxPerp) maxPerp = p;
      }
      const lenCanvas = maxT - minT;
      const lenScreen = lenCanvas * scale;
      if (lenScreen < 20) return null;
      return {
        start: { x: mx + ux * minT, y: my + uy * minT },
        end: { x: mx + ux * maxT, y: my + uy * maxT },
        lenCanvas,
        lenScreen,
        maxPerpCanvas: maxPerp,
        maxPerpScreen: maxPerp * scale,
        mx,
        my,
        ux,
        uy,
        nx,
        ny,
        minT,
        maxT,
      };
    };

    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;

    let inferredStart = null;
    let inferredEnd = null;
    let isDashed = false;
    let color = null;
    let widthCanvas = 3 / scale;

    if (strokeStyle && parts.length === 1) {
      const pts = extractPartPointsCanvas(parts[0]);
      if (pts.length < 2) return null;
      const isExactSegment = pts.length === 2;
      const fit = fitCanvasPointsAsLine(pts);
      if (!fit) return null;
      if (!isExactSegment) {
        if (fit.lenScreen < 28) return null;
        const pathLen = engine.polylineLength(pts);
        const chord = engine.dist(pts[0], pts[pts.length - 1]);
        if (chord * scale < 24 || pathLen / Math.max(1e-6, chord) > 1.18) return null;
        if (fit.maxPerpScreen > Math.max(8, fit.lenScreen * 0.065)) return null;
      }
      inferredStart = isExactSegment ? pts[0] : fit.start;
      inferredEnd = isExactSegment ? pts[1] : fit.end;
      color = strokeStyle.color;
      widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    } else if (strokeStyle && parts.length >= 2) {
      const allPts = [];
      for (let i = 0; i < parts.length; i += 1) {
        const pStyle = parts[i]?.style;
        if (!pStyle?.stroke || pStyle.stroke.width <= 0) return null;
        const pts = extractPartPointsCanvas(parts[i]);
        if (pts.length < 2 || pts.length > 4) return null;
        for (let j = 0; j < pts.length; j += 1) allPts.push(pts[j]);
      }
      const fit = fitCanvasPointsAsLine(allPts);
      const strokeScreenW = (Number(strokeStyle.width) || (3 / scale)) * scale;
      if (!fit || fit.lenScreen < 24 || fit.maxPerpScreen > Math.max(5, strokeScreenW + 2.5)) return null;
      inferredStart = fit.start;
      inferredEnd = fit.end;
      isDashed = true;
      color = strokeStyle.color;
      widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    } else if (!strokeStyle && fillStyle && parts.length === 1) {
      const pts = extractPartPointsCanvas(parts[0]);
      if (pts.length < 4) return null;
      const fit = fitCanvasPointsAsLine(pts);
      if (!fit || fit.lenScreen < 28) return null;
      if (fit.maxPerpScreen > Math.max(10, fit.lenScreen * 0.075)) return null;
      if (fit.lenScreen / Math.max(1, fit.maxPerpScreen * 2) < 4.5) return null;

      let estWidthCanvas = fit.maxPerpCanvas * 2;
      if (pts.length > 6) {
        const slices = [];
        for (let s = 0; s < 3; s += 1) {
          const centerT = fit.minT + fit.lenCanvas * (0.25 + s * 0.25);
          const halfWin = fit.lenCanvas * 0.12;
          let lo = Infinity;
          let hi = -Infinity;
          let count = 0;
          for (let i = 0; i < pts.length; i += 1) {
            const dx = pts[i].x - fit.mx;
            const dy = pts[i].y - fit.my;
            const t = dx * fit.ux + dy * fit.uy;
            if (Math.abs(t - centerT) <= halfWin) {
              const p = dx * fit.nx + dy * fit.ny;
              if (p < lo) lo = p;
              if (p > hi) hi = p;
              count += 1;
            }
          }
          if (count >= 2 && hi > lo) slices.push(hi - lo);
        }
        if (slices.length) {
          slices.sort((a, b) => a - b);
          estWidthCanvas = slices[Math.floor(slices.length / 2)];
        }
      }
      inferredStart = fit.start;
      inferredEnd = fit.end;
      color = fillStyle;
      widthCanvas = Math.max(0.8, Math.min(28 / scale, estWidthCanvas || (3 / scale)));
    } else {
      return null;
    }

    if (!inferredStart || !inferredEnd || !color) return null;
    const strokeScreenW = widthCanvas * scale;
    const hitTolScreen = Math.max(24, strokeScreenW / 2 + 16);
    const distCanvas = pointToCanvasSegmentDist(
      canvasPt.x,
      canvasPt.y,
      inferredStart.x,
      inferredStart.y,
      inferredEnd.x,
      inferredEnd.y,
    );
    if (distCanvas * scale > hitTolScreen) return null;

    const shapeCanvas = engine.recomputeAnchors({
      kind: 'line',
      label: '直线',
      start: inferredStart,
      end: inferredEnd,
      dashed: isDashed,
    });
    const thicknessPx = Math.max(1.5, strokeScreenW);
    return {
      distScreen: distCanvas * scale,
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function inferAxesEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const hitTolScreen = 24;
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || parts.length < 4 || parts.length > 180) return null;
    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;
    if (!strokeStyle || fillStyle) return null;

    const p0 = extractPartPointsCanvas(parts[0]);
    const p1 = extractPartPointsCanvas(parts[1]);
    const p2 = extractPartPointsCanvas(parts[2]);
    const p3 = extractPartPointsCanvas(parts[3]);
    if (p0.length !== 2 || p1.length !== 3 || p2.length !== 2 || p3.length !== 3) return null;
    if (Math.abs(p0[0].y - p0[1].y) * scale > 2 || Math.abs(p2[0].x - p2[1].x) * scale > 2) return null;

    const minX = Math.min(p0[0].x, p0[1].x);
    const maxX = Math.max(p0[0].x, p0[1].x);
    const minY = Math.min(p2[0].y, p2[1].y);
    const maxY = Math.max(p2[0].y, p2[1].y);
    if ((maxX - minX) * scale < 24 || (maxY - minY) * scale < 24) return null;

    const origin = { x: (p2[0].x + p2[1].x) / 2, y: (p0[0].y + p0[1].y) / 2 };
    if (origin.x < minX - 2 / scale || origin.x > maxX + 2 / scale) return null;
    if (origin.y < minY - 2 / scale || origin.y > maxY + 2 / scale) return null;

    // 校验坐标轴箭头尖端（parts[1][1] 在 +x 端，parts[3][1] 在 +y 端）
    const xTip = { x: maxX, y: origin.y };
    const yTip = { x: origin.x, y: minY };
    if (
      Math.hypot(p1[1].x - xTip.x, p1[1].y - xTip.y) * scale > 4 ||
      Math.hypot(p3[1].x - yTip.x, p3[1].y - yTip.y) * scale > 4
    ) {
      return null;
    }

    const distX = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, minX, origin.y, maxX, origin.y);
    const distY = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, origin.x, maxY, origin.x, minY);
    const distScreen = Math.min(distX, distY) * scale;
    const widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    const effectiveTol = Math.max(hitTolScreen, (widthCanvas * scale) / 2 + 16);
    if (distScreen > effectiveTol) return null;

    const shapeCanvas = engine.recomputeAnchors({
      kind: 'axes',
      label: '直角坐标系',
      minX,
      maxX,
      minY,
      maxY,
      origin,
      dashed: false,
    });
    const thicknessPx = Math.max(1.5, widthCanvas * scale);
    return {
      distScreen,
      isOutline: true,
      area: Math.max(1, bbox.w * bbox.h),
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color: strokeStyle.color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function inferClosedShapeEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const diagScreen = Math.hypot(bbox.w, bbox.h) * scale;
    if (diagScreen < 22) return null;

    const hitTolScreen = 18;
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || !parts.length || parts.length > 140) return null;
    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;
    // 仅识别规则描边图形，绝不误判自由压感手写曲线/半圆/字母
    if (!strokeStyle || fillStyle) return null;

    for (let i = 1; i < parts.length; i += 1) {
      const ps = parts[i]?.style;
      if (!ps?.stroke || ps.stroke.width <= 0 || (ps.fill && ps.fill.a > 0)) return null;
    }

    const widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    const thicknessPx = Math.max(1.5, widthCanvas * scale);
    const effectiveTol = Math.max(hitTolScreen, thicknessPx / 2 + 12);

    let shapeCanvas = null;
    if (parts.length === 1) {
      const part = parts[0];
      const cmds = Array.isArray(part?.commands) ? part.commands : [];
      if (!part?.startPoint || cmds.length < 3) return null;
      const tailCmd = cmds[cmds.length - 1];
      const tailPt = tailCmd?.point || tailCmd?.endPoint || null;
      if (!tailPt) return null;
      const closeGapScreen = Math.hypot(part.startPoint.x - tailPt.x, part.startPoint.y - tailPt.y) * scale;
      if (closeGapScreen > Math.max(8, diagScreen * 0.06)) return null;

      const pts = extractPartPointsCanvas(part);
      if (pts.length === 3) {
        shapeCanvas = engine.recomputeAnchors({
          kind: 'triangle',
          label: '三角形',
          vertices: pts.map((p) => ({ x: p.x, y: p.y })),
          dashed: false,
        });
      } else if (pts.length === 4) {
        shapeCanvas = engine.recomputeAnchors({
          kind: 'rect',
          label: '矩形',
          vertices: pts.map((p) => ({ x: p.x, y: p.y })),
          dashed: false,
        });
      } else if (pts.length >= 10 && typeof engine.recognizeShape === 'function') {
        const scaledLoop = pts.concat([pts[0]]).map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const rec = engine.recognizeShape(scaledLoop, { minDimPx: 20 });
        if (rec && !['line', 'arrow', 'arc'].includes(rec.kind)) {
          shapeCanvas = scaleShapeCoordinates(rec, 1 / scale, engine);
        }
      }
    } else if (parts.length === 2) {
      // 重载后的实线箭头（parts[0] 为 2 点箭杆，parts[1] 为 3 点箭头 V 字折线 [left, tip, right]）
      const s0 = extractPartPointsCanvas(parts[0]);
      const head = extractPartPointsCanvas(parts[1]);
      if (s0.length === 2 && head.length === 3) {
        const shaftLen = Math.hypot(s0[1].x - s0[0].x, s0[1].y - s0[0].y);
        const h1Len = Math.hypot(head[0].x - head[1].x, head[0].y - head[1].y);
        const h2Len = Math.hypot(head[2].x - head[1].x, head[2].y - head[1].y);
        const tipDistScreen = Math.hypot(head[1].x - s0[1].x, head[1].y - s0[1].y) * scale;
        if (
          shaftLen * scale >= 24 &&
          h1Len * scale >= 6 && h2Len * scale >= 6 &&
          Math.max(h1Len, h2Len) <= shaftLen * 0.48 &&
          tipDistScreen <= 4
        ) {
          shapeCanvas = engine.recomputeAnchors({
            kind: 'arrow',
            label: '箭头',
            start: { x: s0[0].x, y: s0[0].y },
            end: { x: s0[1].x, y: s0[1].y },
            headSize: (h1Len + h2Len) / 2,
            dashed: false,
          });
        }
      }
      // #102 B: 非闭合两笔叉号 × 独立分支（放在虚线闭合图形分支之前）
      if (!shapeCanvas && s0.length >= 2 && head.length >= 2 && typeof engine.recognizeMultiStroke === 'function') {
        const s0Scaled = s0.map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const s1Scaled = head.map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const crossRec = engine.recognizeMultiStroke([s0Scaled, s1Scaled], { minArmPx: 14 });
        if (crossRec && crossRec.kind === 'cross') {
          shapeCanvas = scaleShapeCoordinates(crossRec, 1 / scale, engine);
        }
      }
    }

    if (!shapeCanvas && parts.length >= 2 && typeof engine.recognizeShape === 'function') {
      // 重载后的虚线圆/椭圆/三角形/四边形或 3D 半虚线圆
      const allPts = [];
      for (let i = 0; i < parts.length; i += 1) {
        const pts = extractPartPointsCanvas(parts[i]);
        for (let j = 0; j < pts.length; j += 1) allPts.push(pts[j]);
      }
      if (allPts.length >= 6) {
        const closeGapScreen = Math.hypot(allPts[0].x - allPts[allPts.length - 1].x, allPts[0].y - allPts[allPts.length - 1].y) * scale;
        if (closeGapScreen <= Math.max(48, diagScreen * 0.35)) {
          const scaledLoop = allPts.concat([allPts[0]]).map((p) => ({ x: p.x * scale, y: p.y * scale }));
          const rec = engine.recognizeShape(scaledLoop, { minDimPx: 20 });
          if (rec && !['line', 'arrow', 'arc'].includes(rec.kind)) {
            shapeCanvas = scaleShapeCoordinates(rec, 1 / scale, engine);
            const firstPts = extractPartPointsCanvas(parts[0]);
            if ((shapeCanvas.kind === 'circle' || shapeCanvas.kind === 'ellipse') && firstPts.length >= 16) {
              shapeCanvas.dashedBackHalf = true;
              shapeCanvas.dashed = false;
            } else {
              shapeCanvas.dashed = true;
              shapeCanvas.dashedBackHalf = false;
            }
          }
        }
      }
    }

    if (!shapeCanvas) return null;
    const isArrow = shapeCanvas.kind === 'arrow';
    const tol = isArrow ? Math.max(24, thicknessPx / 2 + 16) : effectiveTol;
    const distScreen = distanceToShapeCanvas(canvasPt, shapeCanvas, engine) * scale;
    const hitOutline = distScreen <= tol;
    const hitInterior = !isArrow && isPointInsideClosedShape(canvasPt, shapeCanvas);
    if (!hitOutline && !hitInterior) return null;

    return {
      distScreen: hitOutline ? distScreen : Infinity,
      isOutline: hitOutline,
      area: Math.max(1, bbox.w * bbox.h),
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color: strokeStyle.color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function scaleShapeCoordinates(shape, factor, engine) {
    if (!shape || !Number.isFinite(factor)) return shape;
    const copy = engine.cloneShape(shape);
    const sc = (p) => (p ? { ...p, x: p.x * factor, y: p.y * factor } : p);
    if (copy.start) copy.start = sc(copy.start);
    if (copy.end) copy.end = sc(copy.end);
    if (typeof copy.cx === 'number') copy.cx *= factor;
    if (typeof copy.cy === 'number') copy.cy *= factor;
    if (typeof copy.rx === 'number') copy.rx *= factor;
    if (typeof copy.ry === 'number') copy.ry *= factor;
    if (typeof copy.r === 'number') copy.r *= factor;
    if (typeof copy.headSize === 'number') copy.headSize *= factor;
    if (typeof copy.x === 'number') copy.x *= factor;
    if (typeof copy.y === 'number') copy.y *= factor;
    if (typeof copy.w === 'number') copy.w *= factor;
    if (typeof copy.h === 'number') copy.h *= factor;
    if (typeof copy.depthX === 'number') copy.depthX *= factor;
    if (typeof copy.depthY === 'number') copy.depthY *= factor;
    if (typeof copy.height === 'number') copy.height *= factor;
    if (copy.center) copy.center = sc(copy.center);
    if (copy.apex) copy.apex = sc(copy.apex);
    if (copy.lastCircle) {
      copy.lastCircle = { cx: copy.lastCircle.cx * factor, cy: copy.lastCircle.cy * factor, r: copy.lastCircle.r * factor };
    }
    if (copy.rightAngleMark && copy.rightAngleMark.vertex) {
      copy.rightAngleMark = {
        ...copy.rightAngleMark,
        vertex: sc(copy.rightAngleMark.vertex),
        size: (Number(copy.rightAngleMark.size) || 10) * factor,
      };
    }
    if (Array.isArray(copy.base)) copy.base = copy.base.map(sc);
    if (Array.isArray(copy.vertices)) copy.vertices = copy.vertices.map(sc);
    if (Array.isArray(copy.segments)) copy.segments = copy.segments.map((seg) => seg.map(sc));
    if (Array.isArray(copy.alternatives)) copy.alternatives = copy.alternatives.map((alt) => scaleShapeCoordinates(alt, factor, engine));
    if (copy.origin) copy.origin = sc(copy.origin);
    if (typeof copy.minX === 'number') copy.minX *= factor;
    if (typeof copy.maxX === 'number') copy.maxX *= factor;
    if (typeof copy.minY === 'number') copy.minY *= factor;
    if (typeof copy.maxY === 'number') copy.maxY *= factor;
    return engine.recomputeAnchors(copy);
  }

  function findSnappedShapeAtScreenPoint(screenPt) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!screenPt || !editor?.image || !editor?.viewport || !jd?.Vec2 || !engine) {
      return null;
    }
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.length) return null;
    const liveSet = new Set(liveElems);

    let bestOutline = null;
    let bestOutlineDist = Infinity;
    let bestInterior = null;
    let bestInteriorArea = Infinity;

    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element)) continue;
      syncSnappedEntryGeometry(entry);
      const bbox = entry.lastBBox || snapshotElementBBox(entry.element);
      if (!bbox) continue;
      const strokeScreenW = (entry.widthCanvas || 2) * scale;
      const kind = entry.shapeScreen?.kind || '';
      const isOpenShape = kind === 'line' || kind === 'arrow' || kind === 'arc' || kind === 'axes';
      const hitTolScreen = Math.max(isOpenShape ? 24 : 18, strokeScreenW / 2 + (isOpenShape ? 16 : 12));
      const hitTolCanvas = hitTolScreen / scale;

      if (
        canvasPt.x < bbox.x - hitTolCanvas ||
        canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
        canvasPt.y < bbox.y - hitTolCanvas ||
        canvasPt.y > bbox.y + bbox.h + hitTolCanvas
      ) {
        continue;
      }

      const distCanvas = distanceToShapeCanvas(canvasPt, entry.shapeScreen, engine);
      const distScreen = distCanvas * scale;
      if (distScreen <= hitTolScreen) {
        const isCloser = distScreen < bestOutlineDist - 2;
        const isTieNewer = Math.abs(distScreen - bestOutlineDist) <= 2 && (!bestOutline || (entry.createdAt || 0) > (bestOutline.createdAt || 0));
        if (isCloser || isTieNewer) {
          bestOutline = entry;
          bestOutlineDist = distScreen;
        }
        continue;
      }

      if (!bestOutline && isPointInsideClosedShape(canvasPt, entry.shapeScreen)) {
        const area = Math.max(1, bbox.w * bbox.h);
        if (area < bestInteriorArea) {
          bestInterior = entry;
          bestInteriorArea = area;
        }
      }
    }
    if (bestOutline || bestInterior) {
      return bestOutline || bestInterior;
    }

    // 兜底识别画布上未登记的规则图形（重载后的圆/三角形/矩形/坐标系/箭头，以及直拉/手绘快画直线）
    let bestFallbackOutline = null;
    let bestFallbackDist = Infinity;
    let bestFallbackInterior = null;
    let bestFallbackArea = Infinity;
    for (let i = liveElems.length - 1; i >= 0; i -= 1) {
      const el = liveElems[i];
      const elId = el?.getId?.();
      if (elId && state.snappedShapeMap.has(elId)) continue;
      let inferred = null;
      if (typeof inferAxesEntryFromElement === 'function') {
        inferred = inferAxesEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred && typeof inferClosedShapeEntryFromElement === 'function') {
        inferred = inferClosedShapeEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred) {
        inferred = inferStraightLineEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred) continue;
      const isOutline = inferred.isOutline !== false && Number.isFinite(inferred.distScreen);
      if (isOutline) {
        if (inferred.distScreen < bestFallbackDist - 2) {
          bestFallbackOutline = inferred.entry;
          bestFallbackDist = inferred.distScreen;
        }
      } else if (!bestFallbackOutline) {
        const area = inferred.area || Infinity;
        if (area < bestFallbackArea) {
          bestFallbackInterior = inferred.entry;
          bestFallbackArea = area;
        }
      }
    }
    const chosenFallback = bestFallbackOutline || bestFallbackInterior;
    if (chosenFallback) {
      registerSnappedShape(chosenFallback);
      return chosenFallback;
    }
    return null;
  }

  function getCanvasHitPointFromClient(clientX, clientY) {
    if (!els.canvasHost || !els.canvasStage) return null;
    const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
    const hitRect = (renderArea || els.canvasStage).getBoundingClientRect();
    if (!hitRect || (!hitRect.width && !hitRect.height)) return null;
    return { x: clientX - hitRect.left, y: clientY - hitRect.top };
  }

  function isScreenPointOnShapeEntry(screenPt, entry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!screenPt || !entry?.element || !entry.shapeScreen || !editor?.image || !editor?.viewport || !jd?.Vec2 || !engine) {
      return false;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) return false;
    syncSnappedEntryGeometry(entry);
    const bbox = entry.lastBBox || snapshotElementBBox(entry.element);
    if (!bbox) return false;
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const strokeScreenW = (entry.widthCanvas || 2) * scale;
    const kind = entry.shapeScreen?.kind || '';
    const isOpenShape = kind === 'line' || kind === 'arrow' || kind === 'arc' || kind === 'axes';
    const hitTolScreen = Math.max(isOpenShape ? 24 : 18, strokeScreenW / 2 + (isOpenShape ? 16 : 12));
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return false;
    }
    const distScreen = distanceToShapeCanvas(canvasPt, entry.shapeScreen, engine) * scale;
    if (distScreen <= hitTolScreen) return true;
    return isPointInsideClosedShape(canvasPt, entry.shapeScreen);
  }

  function getActiveMovableShapeEntry() {
    if (state.armedShapeMoveEntry) return state.armedShapeMoveEntry;
    if (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden) {
      return state.lastSnappedEntry;
    }
    return null;
  }

  function setShapeMoveHover(active) {
    if (els.canvasStage) {
      els.canvasStage.classList.toggle('is-shape-move-hover', Boolean(active));
    }
  }

  function armShapeForMove(entry) {
    state.armedShapeMoveEntry = entry || null;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function clearArmedShapeMove() {
    if (!state.armedShapeMoveEntry) {
      if (!state.lastSnappedEntry || !els.snapPill || els.snapPill.hidden) {
        setShapeMoveHover(false);
      }
      return;
    }
    state.armedShapeMoveEntry = null;
    setShapeMoveHover(false);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function translateSnappedEntryBy(entry, dxCanvas, dyCanvas) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!entry?.element || !editor || !jd?.Mat33 || !jd?.Vec2) return false;
    if (!Number.isFinite(dxCanvas) || !Number.isFinite(dyCanvas)) return false;
    if (Math.hypot(dxCanvas, dyCanvas) <= 1e-4) return false;
    const liveElems = editor.image?.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) return false;
    if (typeof entry.element.transformBy !== 'function') return false;

    const mat = jd.Mat33.translation(jd.Vec2.of(dxCanvas, dyCanvas));
    editor.dispatch(entry.element.transformBy(mat));
    translateShapeGeometry(entry.shapeScreen, dxCanvas, dyCanvas);
    entry.lastBBox = snapshotElementBBox(entry.element);

    const elId = entry.element.getId?.();
    if (elId && state.shapeAnchorMap.has(elId)) {
      state.shapeAnchorMap.set(
        elId,
        state.shapeAnchorMap.get(elId).map((a) => ({ ...a, x: a.x + dxCanvas, y: a.y + dyCanvas })),
      );
    }
    return true;
  }

  function renderShapeDragWetInk(drag) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.entry?.element || !editor?.display?.getWetInkRenderer || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) {
      return;
    }
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    const mat = jd.Mat33.translation(jd.Vec2.of(drag.dxCanvas, drag.dyCanvas));
    wet.pushTransform(mat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(mat.inverse())
        : vis;
      drag.entry.element.render(wet, clip);
    } finally {
      wet.popTransform();
    }
  }

  function resetShapeDragState() {
    state.shapeDrag = {
      active: false,
      mode: null,
      entry: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      curCanvas: null,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: false,
      wasFromArmedMove: false,
    };
  }

  function restoreDetachedDragElement(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !drag.entry?.element || !editor?.image) return;
    drag.detached = false;
    const el = drag.entry.element;
    const alreadyIn = typeof editor.image.findParent === 'function'
      ? Boolean(editor.image.findParent(el))
      : (editor.image.getAllElements?.() || []).includes(el);
    if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
      editor.image.addComponentDirectly(el);
    }
  }

  function cancelShapeDrag() {
    const drag = state.shapeDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedDragElement(drag);
    resetShapeDragState();
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function beginShapeDrag(evt, entry, { mode = 'left', fromSnapPill = false, fromArmedMove = false } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !entry?.element || !editor?.viewport || !jd?.Vec2) return false;
    cancelShapeDrag();
    syncSnappedEntryGeometry(entry);
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return false;
    const startCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    state.shapeDrag = {
      active: true,
      mode,
      entry,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: { x: startCanvas.x, y: startCanvas.y },
      curCanvas: { x: startCanvas.x, y: startCanvas.y },
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: Boolean(fromSnapPill),
      wasFromArmedMove: Boolean(fromArmedMove),
    };
    return true;
  }

  function updateShapeDrag(evt) {
    const drag = state.shapeDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    const thresholdPx = drag.mode === 'right' ? 5 : 3;
    if (!drag.moved) {
      if (moveDistPx < thresholdPx) return true;
      drag.moved = true;
      if (drag.mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      hideSnapPill({ keepArmedMove: true });
      hideAxesPrompt();
      setShapeMoveHover(false);
      if (els.canvasStage) els.canvasStage.classList.add('is-dragging-shape');
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.entry?.element) {
        editor.image.removeElementDirectly(drag.entry.element);
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.shapeDrag === drag && drag.active && drag.moved) {
            renderShapeDragWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    let dx = curCanvas.x - drag.startCanvas.x;
    let dy = curCanvas.y - drag.startCanvas.y;
    if (state.keyHold.shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    drag.curCanvas = { x: drag.startCanvas.x + dx, y: drag.startCanvas.y + dy };
    drag.dxCanvas = dx;
    drag.dyCanvas = dy;
    if (drag.mode === 'right') {
      state.suppressContextMenuUntil = Date.now() + 700;
    }
    renderShapeDragWetInk(drag);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    return true;
  }

  function finishShapeDrag(evt) {
    const drag = state.shapeDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;

    const { entry, mode, moved, dxCanvas, dyCanvas, wasFromSnapPill, wasFromArmedMove } = drag;
    restoreDetachedDragElement(drag);
    resetShapeDragState();
    editor?.clearWetInk?.();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');

    if (moved) {
      if (mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      const committed = translateSnappedEntryBy(entry, dxCanvas, dyCanvas);
      if (!committed) editor?.queueRerender?.();
      clearArmedShapeMove();
      setShapeMoveHover(false);
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      if (committed && entry?.shapeScreen?.kind === 'arrow') {
        schedulePerpendicularAxesCheck(entry);
      }
      return true;
    }

    if (mode === 'left') {
      if (wasFromSnapPill) {
        hideSnapPill();
      } else if (wasFromArmedMove && entry) {
        // 刚点了「拖动位置」时轻点图形不误取消，便于直接按住拖动
        armShapeForMove(entry);
      }
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    return true;
  }

  function hideSnapPill({ keepArmedMove = false } = {}) {
    clearTimeout(state.snapPillTimer);
    state.snapPillTimer = null;
    state.lastSnappedEntry = null;
    state.snapPillAnchorCanvas = null;
    if (els.snapPill) {
      els.snapPill.hidden = true;
      els.snapPill.classList.remove('is-below');
    }
    if (!keepArmedMove && state.armedShapeMoveEntry) {
      state.armedShapeMoveEntry = null;
    }
    if (!state.armedShapeMoveEntry && els.canvasStage) {
      els.canvasStage.classList.remove('is-shape-move-hover');
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function showSnapPill(entry, { anchorScreen = null } = {}) {
    if (!els.snapPill || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2 || !entry) return;
    clearTimeout(state.snapPillTimer);
    state.snapPillTimer = null;
    state.lastSnappedEntry = entry;
    state.activeParamShapeEntry = entry;
    state.armedShapeMoveEntry = null;
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    const vp = state.editor.viewport;
    if (anchorScreen && Number.isFinite(anchorScreen.x) && Number.isFinite(anchorScreen.y)) {
      state.snapPillAnchorCanvas = vp.screenToCanvas(window.jsdraw.Vec2.of(anchorScreen.x, anchorScreen.y));
    }

    let anchorPt = null;
    if (state.snapPillAnchorCanvas) {
      anchorPt = vp.canvasToScreen(state.snapPillAnchorCanvas);
    } else {
      const bbox = entry.element?.getBBox?.();
      if (!bbox) return;
      anchorPt = vp.canvasToScreen(window.jsdraw.Vec2.of(bbox.x + bbox.w / 2, bbox.y));
    }

    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const left = Math.max(156, Math.min(stageW - 156, anchorPt.x));
    const placeBelow = anchorPt.y < 76;
    const top = placeBelow
      ? Math.max(18, Math.min(stageH - 44, anchorPt.y + 14))
      : Math.max(54, Math.min(stageH - 28, anchorPt.y - 12));

    els.snapPill.classList.toggle('is-below', placeBelow);
    els.snapPill.style.left = `${Math.round(left)}px`;
    els.snapPill.style.top = `${Math.round(top)}px`;
    if (els.snapPillLabel) els.snapPillLabel.textContent = entry.shapeScreen?.label || '已规整';

    const kind = entry.shapeScreen?.kind || '';
    const moveBtn = els.snapPill.querySelector('[data-snap-action="move"]');
    const dashBtn = els.snapPill.querySelector('[data-snap-action="dashed"]');
    const arrowBtn = els.snapPill.querySelector('[data-snap-action="arrow"]');
    const altBtn = els.snapPill.querySelector('[data-snap-action="alt"]');
    const backDashBtn = els.snapPill.querySelector('[data-snap-action="back-dash"]');
    const solidAxisBtn = els.snapPill.querySelector('[data-snap-action="solid-axis"]');
    const labelsBtn = els.snapPill.querySelector('[data-snap-action="labels"]');
    const unbindBtn = els.snapPill.querySelector('[data-snap-action="unbind"]');
    const rebindBtn = els.snapPill.querySelector('[data-snap-action="rebind"]');
    const perpBisectorBtn = els.snapPill.querySelector('[data-snap-action="perp-bisector"]');
    const altitudeBtn = els.snapPill.querySelector('[data-snap-action="altitude"]');
    const angleBisectorBtn = els.snapPill.querySelector('[data-snap-action="angle-bisector"]');
    const medianBtn = els.snapPill.querySelector('[data-snap-action="median"]');
    const circumcircleBtn = els.snapPill.querySelector('[data-snap-action="circumcircle"]');
    const tangentBtn = els.snapPill.querySelector('[data-snap-action="tangent"]');
    const revertBtn = els.snapPill.querySelector('[data-snap-action="revert"]');
    if (moveBtn) {
      moveBtn.hidden = false;
      moveBtn.classList.remove('is-active');
    }
    if (dashBtn) {
      dashBtn.hidden = kind === 'axes';
      dashBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.dashed));
      dashBtn.textContent = entry.shapeScreen?.dashed ? '实线' : '虚线';
    }
    if (arrowBtn) {
      arrowBtn.hidden = !(kind === 'line' || kind === 'arrow');
      arrowBtn.classList.toggle('is-active', kind === 'arrow');
      arrowBtn.textContent = kind === 'arrow' ? '改成直线' : '改成向量';
    }
    if (altBtn) {
      const alts = Array.isArray(entry.shapeScreen?.alternatives) ? entry.shapeScreen.alternatives : [];
      const primaryAlt = alts.find((a) => {
        if (!a || !a.kind || a.kind === kind) return false;
        // 直线/向量已由 arrowBtn 直接处理，避免重复按钮
        if ((kind === 'line' && a.kind === 'arrow') || (kind === 'arrow' && a.kind === 'line')) return false;
        return true;
      });
      if (primaryAlt) {
        altBtn.hidden = false;
        const altLabelMap = {
          arc: '这是圆弧？',
          line: '改成直线',
          check: '改成对号',
          cross: '改成叉号',
          circle: '改成正圆',
          ellipse: '改成椭圆',
          triangle: '改成三角形',
        };
        altBtn.textContent = altLabelMap[primaryAlt.kind] || `改成${primaryAlt.label || '另一图形'}`;
      } else {
        altBtn.hidden = true;
      }
    }
    if (backDashBtn) {
      backDashBtn.hidden = !(kind === 'ellipse' || kind === 'circle');
      backDashBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.dashedBackHalf));
    }
    if (solidAxisBtn) {
      const isSolidWithAxis = kind === 'cylinder' || kind === 'cone' || kind === 'pyramid';
      solidAxisBtn.hidden = !isSolidWithAxis;
      solidAxisBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.showAxis));
      solidAxisBtn.textContent = entry.shapeScreen?.showAxis ? '隐藏高线' : '显示高线';
    }
    if (labelsBtn) {
      const hasVerts = kind === 'inscribedPolygon'
        || kind === 'cuboid'
        || kind === 'pyramid'
        || (!entry.shapeScreen?.open && kind !== 'check' && Array.isArray(entry.shapeScreen?.vertices) && entry.shapeScreen.vertices.length >= 3);
      labelsBtn.hidden = !hasVerts;
      labelsBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.showLabels));
      labelsBtn.textContent = entry.shapeScreen?.showLabels ? '隐藏字母' : '标字母';
    }
    const isTri = (kind === 'triangle' && Array.isArray(entry.shapeScreen?.vertices) && entry.shapeScreen.vertices.length === 3)
      || (kind === 'inscribedPolygon' && Array.isArray(entry.shapeScreen?.angles) && entry.shapeScreen.angles.length === 3);
    const isFreePoly = !entry.shapeScreen?.open
      && kind !== 'inscribedPolygon'
      && kind !== 'check'
      && kind !== 'cuboid'
      && kind !== 'pyramid'
      && Array.isArray(entry.shapeScreen?.vertices)
      && entry.shapeScreen.vertices.length >= 3;
    const hasRebindCircle = isFreePoly && Boolean(findNearestLiveCircleForShape(entry.shapeScreen));
    if (unbindBtn) unbindBtn.hidden = kind !== 'inscribedPolygon';
    if (rebindBtn) rebindBtn.hidden = !hasRebindCircle;
    if (perpBisectorBtn) perpBisectorBtn.hidden = !(kind === 'line' || kind === 'arrow');
    if (altitudeBtn) altitudeBtn.hidden = !isTri;
    if (angleBisectorBtn) angleBisectorBtn.hidden = !isTri;
    if (medianBtn) medianBtn.hidden = !isTri;
    if (circumcircleBtn) circumcircleBtn.hidden = !isTri;
    if (tangentBtn) tangentBtn.hidden = kind !== 'circle';
    if (revertBtn) {
      revertBtn.hidden = !entry.rawStroke && !(Array.isArray(entry.rawElements) && entry.rawElements.length);
    }

    els.snapPill.hidden = false;
    if (typeof setShapeMoveHover === 'function' && anchorScreen) {
      setShapeMoveHover(true);
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function findNearestLiveCircleForShape(polyShape) {
    if (!polyShape) return null;
    const liveSet = new Set(state.editor?.image?.getAllElements?.() || []);
    const verts = Array.isArray(polyShape.vertices) ? polyShape.vertices : [];
    const cx = verts.length ? verts.reduce((s, p) => s + p.x, 0) / verts.length : 0;
    const cy = verts.length ? verts.reduce((s, p) => s + p.y, 0) / verts.length : 0;
    let bestCircle = null;
    let bestDist = Infinity;
    for (const item of state.snappedShapeMap.values()) {
      if (!item?.element || !liveSet.has(item.element) || item.shapeScreen?.kind !== 'circle') continue;
      syncSnappedEntryGeometry(item);
      const c = item.shapeScreen;
      const d = Math.hypot((c.cx || 0) - cx, (c.cy || 0) - cy);
      if (d < bestDist) {
        bestDist = d;
        bestCircle = c;
      }
    }
    if (bestCircle) return bestCircle;
    if (polyShape.lastCircle && Number.isFinite(polyShape.lastCircle.cx) && Number.isFinite(polyShape.lastCircle.r)) {
      return { kind: 'circle', cx: polyShape.lastCircle.cx, cy: polyShape.lastCircle.cy, rx: polyShape.lastCircle.r, ry: polyShape.lastCircle.r, r: polyShape.lastCircle.r };
    }
    return null;
  }

  function commitConstructedShape(shapeCanvas, sourceEntry, toastText) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!shapeCanvas || !editor || !jd || !engine) return null;
    const subpaths = engine.buildShapeSubpaths(shapeCanvas, {
      dashLen: sourceEntry?.dashLen || 12,
      gapLen: sourceEntry?.gapLen || 8,
    });
    const stroke = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: sourceEntry?.color || hexToColor4('#157a5e', 1),
      widthCanvas: Math.max(0.8, (sourceEntry?.widthCanvas || 2.4) * 0.9),
      isScreenSpace: false,
    });
    if (!stroke) return null;
    attachParametricMetadata(stroke, shapeCanvas);
    editor.dispatch(jd.EditorImage.addComponent(stroke, true));
    const entry = registerSnappedShape({
      element: stroke,
      rawStroke: null,
      shapeScreen: shapeCanvas,
      color: sourceEntry?.color || hexToColor4('#157a5e', 1),
      widthCanvas: Math.max(0.8, (sourceEntry?.widthCanvas || 2.4) * 0.9),
      dashLen: sourceEntry?.dashLen || 12,
      gapLen: sourceEntry?.gapLen || 8,
    });
    if (entry && Array.isArray(shapeCanvas.anchors)) {
      state.shapeAnchorMap.set(stroke.getId(), shapeCanvas.anchors);
    }
    state.activeParamShapeEntry = entry;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    if (toastText) showToast(toastText, 'info', 2000);
    return entry;
  }

  function applySnapPillAction(action) {
    const entry = state.lastSnappedEntry;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry || !editor || !jd || !engine) return;

    const currentElems = editor.image?.getAllElements?.() || [];
    if (!currentElems.includes(entry.element)) {
      hideSnapPill();
      return;
    }

    if (action === 'move') {
      if (typeof armShapeForMove === 'function') {
        armShapeForMove(entry);
      } else {
        state.armedShapeMoveEntry = entry;
      }
      hideSnapPill({ keepArmedMove: true });
      if (typeof setShapeMoveHover === 'function') setShapeMoveHover(true);
      showToast('按住图形拖动调整位置（按 Esc 或点空白处结束）', 'info', 2200);
      return;
    }

    if (action === 'labels') {
      entry.shapeScreen.showLabels = !entry.shapeScreen.showLabels;
      attachParametricMetadata(entry.element, entry.shapeScreen);
      state.dirty = true;
      scheduleAutoSave();
      hideSnapPill();
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(entry.shapeScreen.showLabels ? '已开启顶点字母标注（A/B/C…）' : '已隐藏顶点字母标注', 'info', 1600);
      return;
    }

    if (['perp-bisector', 'altitude', 'angle-bisector', 'median', 'circumcircle', 'tangent'].includes(action)) {
      let constructed = null;
      let toast = '';
      if (action === 'perp-bisector' && typeof engine.buildPerpendicularBisector === 'function') {
        constructed = engine.buildPerpendicularBisector(entry.shapeScreen);
        toast = '已构造线段中垂线（含直角记号 · Ctrl+Z 可撤销）';
      } else if (action === 'altitude' && typeof engine.buildTriangleAltitude === 'function') {
        const idx = Number(entry._altVertexIdx || 0) % 3;
        entry._altVertexIdx = (idx + 1) % 3;
        constructed = engine.buildTriangleAltitude(entry.shapeScreen, idx);
        toast = `已从顶点 ${'ABC'[idx]} 向对边作高（再点切换下一顶点 · Ctrl+Z 可撤销）`;
      } else if (action === 'angle-bisector' && typeof engine.buildTriangleAngleBisector === 'function') {
        const idx = Number(entry._bisVertexIdx || 0) % 3;
        entry._bisVertexIdx = (idx + 1) % 3;
        constructed = engine.buildTriangleAngleBisector(entry.shapeScreen, idx);
        toast = `已作 ∠${'ABC'[idx]} 的角平分线（再点切换下一顶点 · Ctrl+Z 可撤销）`;
      } else if (action === 'median' && typeof engine.buildTriangleMedian === 'function') {
        const idx = Number(entry._medVertexIdx || 0) % 3;
        entry._medVertexIdx = (idx + 1) % 3;
        constructed = engine.buildTriangleMedian(entry.shapeScreen, idx);
        toast = `已作顶点 ${'ABC'[idx]} 的中线（再点切换下一顶点 · Ctrl+Z 可撤销）`;
      } else if (action === 'circumcircle' && typeof engine.buildTriangleCircumcircle === 'function') {
        constructed = engine.buildTriangleCircumcircle(entry.shapeScreen);
        toast = '已构造三角形外接圆（Ctrl+Z 可撤销）';
      } else if (action === 'tangent' && typeof engine.buildCircleTangent === 'function') {
        const anchor = state.snapPillAnchorCanvas;
        const ang = anchor
          ? Math.atan2(anchor.y - entry.shapeScreen.cy, anchor.x - entry.shapeScreen.cx)
          : -Math.PI / 4;
        constructed = engine.buildCircleTangent(entry.shapeScreen, ang);
        toast = '已过右键点附近构造圆的切线（含直角记号 · Ctrl+Z 可撤销）';
      }
      hideSnapPill();
      if (constructed) {
        commitConstructedShape(constructed, entry, toast);
      } else {
        showToast('当前图形无法完成该几何构造', 'info', 1800);
      }
      return;
    }

    if (action === 'revert') {
      if (!entry.rawStroke && Array.isArray(entry.rawElements) && entry.rawElements.length) {
        const cmd = jd.uniteCommands([
          new jd.Erase([entry.element]),
          ...entry.rawElements.map((el) => jd.EditorImage.addComponent(el, true)),
        ]);
        editor.dispatch(cmd);
        state.shapeAnchorMap.delete(entry.element.getId());
        state.snappedShapeMap.delete(entry.element.getId());
        if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = null;
        hideSnapPill();
        showToast('已还原为独立线段', 'info', 1600);
        return;
      }
      if (!entry.rawStroke) {
        hideSnapPill();
        return;
      }
      let strokeToRestore = entry.rawStroke;
      const curBox = entry.element.getBBox?.();
      const rawBox = entry.rawStroke.getBBox?.();
      if (
        curBox &&
        rawBox &&
        typeof entry.rawStroke.clone === 'function' &&
        typeof entry.rawStroke.applyTransformation === 'function' &&
        jd.Mat33 &&
        jd.Vec2
      ) {
        const dx = (curBox.x + curBox.w / 2) - (rawBox.x + rawBox.w / 2);
        const dy = (curBox.y + curBox.h / 2) - (rawBox.y + rawBox.h / 2);
        if (Math.hypot(dx, dy) > 1) {
          strokeToRestore = entry.rawStroke.clone();
          strokeToRestore.applyTransformation(jd.Mat33.translation(jd.Vec2.of(dx, dy)));
        }
      }
      const cmd = jd.uniteCommands([
        new jd.Erase([entry.element]),
        jd.EditorImage.addComponent(strokeToRestore, true),
      ]);
      editor.dispatch(cmd);
      state.shapeAnchorMap.delete(entry.element.getId());
      hideSnapPill();
      showToast('已还原手绘笔迹', 'info', 1600);
      return;
    }

    let nextShape = engine.cloneShape(entry.shapeScreen);
    if (action === 'alt') {
      const alts = Array.isArray(entry.shapeScreen?.alternatives) ? entry.shapeScreen.alternatives : [];
      const curKind = entry.shapeScreen?.kind || '';
      const altTarget = alts.find((a) => {
        if (!a || !a.kind || a.kind === curKind) return false;
        if ((curKind === 'line' && a.kind === 'arrow') || (curKind === 'arrow' && a.kind === 'line')) return false;
        return true;
      });
      if (!altTarget) {
        hideSnapPill();
        return;
      }
      const swapped = engine.cloneShape(altTarget);
      swapped.dashed = Boolean(entry.shapeScreen?.dashed);
      const prevClone = engine.cloneShape(entry.shapeScreen);
      prevClone.alternatives = [];
      swapped.alternatives = [prevClone];
      nextShape = engine.recomputeAnchors(swapped);
    } else if (action === 'dashed') {
      nextShape.dashed = !nextShape.dashed;
      if (nextShape.dashed) nextShape.dashedBackHalf = false;
    } else if (action === 'arrow') {
      if (nextShape.kind === 'line') {
        const vpScale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
        nextShape.kind = 'arrow';
        nextShape.label = '向量';
        nextShape.headSize = Math.max(11 / vpScale, Math.min(26 / vpScale, engine.dist(nextShape.start, nextShape.end) * 0.22));
      } else if (nextShape.kind === 'arrow') {
        nextShape.kind = 'line';
        nextShape.label = '直线';
      }
    } else if (action === 'back-dash') {
      nextShape.dashedBackHalf = !nextShape.dashedBackHalf;
      if (nextShape.dashedBackHalf) nextShape.dashed = false;
    } else if (action === 'solid-axis') {
      nextShape.showAxis = !nextShape.showAxis;
    } else if (action === 'unbind' && typeof engine.unbindInscribedPolygon === 'function') {
      const unbound = engine.unbindInscribedPolygon(entry.shapeScreen);
      if (!unbound) {
        hideSnapPill();
        return;
      }
      nextShape = unbound;
    } else if (action === 'rebind' && typeof engine.rebindPolygonToCircle === 'function') {
      const targetCircle = findNearestLiveCircleForShape(entry.shapeScreen);
      const rebound = targetCircle ? engine.rebindPolygonToCircle(entry.shapeScreen, targetCircle) : null;
      if (!rebound) {
        hideSnapPill();
        showToast('未能找到可吸附的目标圆或顶点重合', 'info', 1800);
        return;
      }
      nextShape = rebound;
    }

    const subpaths = engine.buildShapeSubpaths(nextShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, entry.viewportSnapshot || editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) {
      hideSnapPill();
      return;
    }
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(rebuilt, nextShape);
    }

    const cmd = jd.uniteCommands([
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ]);
    editor.dispatch(cmd);
    const oldId = entry.element.getId();
    const oldAnchors = state.shapeAnchorMap.get(oldId);
    state.shapeAnchorMap.delete(oldId);
    if (oldAnchors) state.shapeAnchorMap.set(rebuilt.getId(), oldAnchors);

    // 保留旧 element 的历史快照，确保 Ctrl+Z / Ctrl+Y 后右键微调依然精准匹配当前版本
    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: nextShape,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    state.snappedShapeMap.set(rebuilt.getId(), nextEntry);
    hideSnapPill();
    if (nextShape.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
      schedulePerpendicularAxesCheck(nextEntry);
    }
  }

  // ------------------------- 垂直双箭头轻提示生成可移动坐标系 -------------------------

  function arrowShapeToScreen(shapeCanvas, vp, jd) {
    if (!shapeCanvas || shapeCanvas.kind !== 'arrow' || !shapeCanvas.start || !shapeCanvas.end || !vp || !jd?.Vec2) {
      return null;
    }
    const s = vp.canvasToScreen(jd.Vec2.of(shapeCanvas.start.x, shapeCanvas.start.y));
    const e = vp.canvasToScreen(jd.Vec2.of(shapeCanvas.end.x, shapeCanvas.end.y));
    return {
      kind: 'arrow',
      start: { x: s.x, y: s.y },
      end: { x: e.x, y: e.y },
    };
  }

  function findPerpendicularArrowCandidate(anchorEntry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (
      !anchorEntry?.element ||
      anchorEntry.shapeScreen?.kind !== 'arrow' ||
      !editor?.image ||
      !editor?.viewport ||
      !jd?.Vec2 ||
      !engine?.detectPerpendicularAxesFromArrows
    ) {
      return null;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(anchorEntry.element)) return null;
    const liveSet = new Set(liveElems);
    const vp = editor.viewport;
    syncSnappedEntryGeometry(anchorEntry);
    const aScreen = arrowShapeToScreen(anchorEntry.shapeScreen, vp, jd);
    if (!aScreen) return null;
    const anchorId = anchorEntry.element.getId?.() || '';

    let best = null;
    for (const other of state.snappedShapeMap.values()) {
      if (!other?.element || other.element === anchorEntry.element || !liveSet.has(other.element)) continue;
      if (other.shapeScreen?.kind !== 'arrow') continue;
      const otherId = other.element.getId?.() || '';
      const pairKey = [anchorId, otherId].sort().join('|');
      if (state.dismissedAxesPairs && state.dismissedAxesPairs.has(pairKey)) continue;
      syncSnappedEntryGeometry(other);
      const bScreen = arrowShapeToScreen(other.shapeScreen, vp, jd);
      if (!bScreen) continue;
      const detection = engine.detectPerpendicularAxesFromArrows(aScreen, bScreen, { scale: 1 });
      if (!detection) continue;
      const better = !best
        || detection.gapPx < best.detection.gapPx - 3
        || (Math.abs(detection.gapPx - best.detection.gapPx) <= 3 && (other.createdAt || 0) > (best.arrowB.createdAt || 0));
      if (better) {
        best = {
          arrowA: anchorEntry,
          arrowB: other,
          pairKey,
          detection,
        };
      }
    }
    return best;
  }

  function hideAxesPrompt() {
    const ap = state.axesPrompt;
    if (!ap) return;
    clearTimeout(ap.timer);
    clearTimeout(ap.checkTimer);
    ap.timer = null;
    ap.checkTimer = null;
    ap.visible = false;
    ap.arrowA = null;
    ap.arrowB = null;
    ap.pairKey = '';
    ap.originCanvas = null;
    ap.hovering = false;
    if (els.axesPrompt) {
      els.axesPrompt.hidden = true;
      els.axesPrompt.classList.remove('is-below');
    }
  }

  function positionAxesPrompt() {
    const ap = state.axesPrompt;
    if (!ap?.visible || !ap.originCanvas || !els.axesPrompt || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2) {
      return;
    }
    const vp = state.editor.viewport;
    const pt = vp.canvasToScreen(window.jsdraw.Vec2.of(ap.originCanvas.x, ap.originCanvas.y));
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const left = Math.max(170, Math.min(stageW - 170, pt.x));
    const placeBelow = pt.y < 96;
    const top = placeBelow
      ? Math.max(24, Math.min(stageH - 46, pt.y + 20))
      : Math.max(60, Math.min(stageH - 30, pt.y - 18));
    els.axesPrompt.classList.toggle('is-below', placeBelow);
    els.axesPrompt.style.left = `${Math.round(left)}px`;
    els.axesPrompt.style.top = `${Math.round(top)}px`;
  }

  function armAxesPromptAutoHide() {
    const ap = state.axesPrompt;
    if (!ap || !ap.visible) return;
    clearTimeout(ap.timer);
    ap.timer = setTimeout(() => {
      if (state.axesPrompt?.visible && !state.axesPrompt.hovering) {
        hideAxesPrompt();
      }
    }, 9000);
  }

  function showAxesPrompt(candidate) {
    if (!candidate || !els.axesPrompt || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2) return;
    const ap = state.axesPrompt;
    clearTimeout(ap.timer);
    ap.timer = null;
    const originScreen = candidate.detection.origin;
    const originCanvas = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(originScreen.x, originScreen.y));
    ap.visible = true;
    ap.arrowA = candidate.arrowA;
    ap.arrowB = candidate.arrowB;
    ap.pairKey = candidate.pairKey;
    ap.originCanvas = { x: originCanvas.x, y: originCanvas.y };
    ap.hovering = false;
    positionAxesPrompt();
    els.axesPrompt.hidden = false;
    if (typeof triggerFxRipple === 'function') {
      triggerFxRipple(originScreen.x, originScreen.y, '#157a5e');
    }
    armAxesPromptAutoHide();
  }

  function dismissAxesPrompt({ remember = true } = {}) {
    if (remember && state.axesPrompt?.pairKey && state.dismissedAxesPairs) {
      state.dismissedAxesPairs.add(state.axesPrompt.pairKey);
    }
    hideAxesPrompt();
  }

  function schedulePerpendicularAxesCheck(arrowEntry) {
    const ap = state.axesPrompt;
    if (!ap || !arrowEntry || arrowEntry.shapeScreen?.kind !== 'arrow') return;
    clearTimeout(ap.checkTimer);
    ap.checkTimer = setTimeout(() => {
      ap.checkTimer = null;
      const candidate = findPerpendicularArrowCandidate(arrowEntry);
      if (candidate) {
        showAxesPrompt(candidate);
      }
    }, 40);
  }

  function confirmCreateAxesFromPrompt() {
    const ap = state.axesPrompt;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!ap?.visible || !ap.arrowA?.element || !ap.arrowB?.element || !editor?.image || !editor?.viewport || !jd || !engine) {
      hideAxesPrompt();
      return null;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(ap.arrowA.element) || !liveElems.includes(ap.arrowB.element)) {
      hideAxesPrompt();
      return null;
    }

    const vp = editor.viewport;
    syncSnappedEntryGeometry(ap.arrowA);
    syncSnappedEntryGeometry(ap.arrowB);
    const aScreen = arrowShapeToScreen(ap.arrowA.shapeScreen, vp, jd);
    const bScreen = arrowShapeToScreen(ap.arrowB.shapeScreen, vp, jd);
    const detection = engine.detectPerpendicularAxesFromArrows(aScreen, bScreen, { scale: 1 });
    if (!detection || !detection.axesShape) {
      hideAxesPrompt();
      return null;
    }

    const color = ap.arrowA.color || ap.arrowB.color || hexToColor4('#1c242b', 1);
    const widthCanvas = ap.arrowA.widthCanvas || ap.arrowB.widthCanvas || (3 / Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1));
    const subpaths = engine.buildShapeSubpaths(detection.axesShape);
    const axesStroke = engine.buildJsDrawStrokeFromSubpaths(jd, vp, subpaths, {
      color,
      widthCanvas,
      isScreenSpace: true,
    });
    if (!axesStroke) {
      hideAxesPrompt();
      return null;
    }

    const arrowA = ap.arrowA;
    const arrowB = ap.arrowB;
    const cmd = jd.uniteCommands([
      new jd.Erase([arrowA.element, arrowB.element]),
      jd.EditorImage.addComponent(axesStroke, true),
    ]);
    editor.dispatch(cmd);

    state.shapeAnchorMap.delete(arrowA.element.getId?.());
    state.shapeAnchorMap.delete(arrowB.element.getId?.());

    const shapeCanvas = convertShapeScreenToCanvas(detection.axesShape, vp, jd);
    if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
      state.shapeAnchorMap.set(axesStroke.getId(), shapeCanvas.anchors);
    }
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const axesEntry = {
      element: axesStroke,
      rawStroke: null,
      shapeScreen: shapeCanvas,
      color,
      widthCanvas,
      dashLen: Math.max(9, widthCanvas * scale * 3.1) / scale,
      gapLen: Math.max(6, widthCanvas * scale * 2.2) / scale,
    };
    registerSnappedShape(axesEntry);
    hideAxesPrompt();
    if (typeof triggerFxRipple === 'function') {
      triggerFxRipple(detection.origin.x, detection.origin.y, '#157a5e');
    }
    showToast('已生成直角坐标系（右键可拖动位置，Ctrl+Z 可还原）', 'info', 2400);
    return axesEntry;
  }

  /**
   * 尝试执行 OneNote 乱划擦除：
   * 检测单笔急折返涂抹，若实际穿过已有笔迹（且非题面卡），撤销涂抹本身并一次性擦除被盖笔迹
   */
  function tryScratchEraseAfterFreehand(rawScreenPts, durationMs, addedStroke) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor?.image || !editor?.viewport || !jd || !engine) return false;

    const res = engine.detectScratchEraseGesture(rawScreenPts, { durationMs });
    if (!res.detected) return false;

    const vp = editor.viewport;
    const pad = 4;
    const box = res.coreBBox || res.bbox;
    const tl = vp.screenToCanvas(jd.Vec2.of(box.minX - pad, box.minY - pad));
    const br = vp.screenToCanvas(jd.Vec2.of(box.maxX + pad, box.maxY + pad));
    const searchRect = jd.Rect2.fromCorners(tl, br);
    const candidates = editor.image.getElementsIntersectingRegion(searchRect);
    const addedId = addedStroke && typeof addedStroke.getId === 'function' ? addedStroke.getId() : null;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const hitHalfCanvas = 5.5 / scale;
    const coreDiagCanvas = Math.max(1, (box.diag || Math.hypot(box.w || 1, box.h || 1)) / scale);

    const sampleCanvasRects = (res.hitPoints || rawScreenPts).map((p) => {
      const cp = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
      return new jd.Rect2(cp.x - hitHalfCanvas, cp.y - hitHalfCanvas, hitHalfCanvas * 2, hitHalfCanvas * 2);
    });

    const victims = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el) continue;
      if (addedId && el.getId?.() === addedId) continue;
      if (typeof el.isBackground === 'function' && el.isBackground()) continue;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) continue;
      // #79 Part 1: 要求密集涂抹核心区多点命中，避免引笔/收笔尾巴轻擦 1px 就整条删掉旁边的字或坐标轴
      let hitCount = 0;
      const elBox = el.getBBox?.();
      for (let j = 0; j < sampleCanvasRects.length; j += 1) {
        const sr = sampleCanvasRects[j];
        if (elBox && !elBox.intersects(sr)) continue;
        if (typeof el.intersectsRect === 'function') {
          if (el.intersectsRect(sr)) hitCount += 1;
        } else {
          hitCount += 1;
        }
      }
      if (hitCount === 0) continue;
      const elMaxDim = elBox ? Math.max(elBox.w || 0, elBox.h || 0) : 0;
      const elDiag = elBox ? Math.hypot(elBox.w || 0, elBox.h || 0) : 0;
      const isTinyMark = elMaxDim <= 28 / scale;
      if (!isTinyMark && hitCount < 2) continue;
      // 对远大于涂抹区的长直线/坐标系/大图形要求足够比例的重叠，防止擦字时顺带删掉穿过的坐标轴
      if (elDiag > coreDiagCanvas * 2.4 && hitCount < Math.max(3, Math.ceil(sampleCanvasRects.length * 0.28))) {
        continue;
      }
      victims.push(el);
    }

    if (!victims.length) return false;

    // 先静默回退刚落下的涂抹笔迹，再派发一次干净的 Erase(victims)
    // 这样按一次 Ctrl+Z 只会复原被擦掉的笔记，涂抹本身绝不会重新出现！
    state.lastConsumedInkAt = Date.now();
    state.suppressCommandEvents = true;
    try {
      if (editor.history && editor.history.undoStackSize > 0) {
        editor.history.undo();
      }
    } finally {
      state.suppressCommandEvents = false;
    }

    editor.dispatch(new jd.Erase(victims));
    victims.forEach((v) => {
      if (typeof v.getId === 'function') state.shapeAnchorMap.delete(v.getId());
    });
    triggerEraseDissolveFx(res.bbox);
    showToast(`已划拉擦除 ${victims.length} 笔（Ctrl+Z 可复原）`, 'info', 1800);
    return true;
  }

  function convertShapeScreenToCanvas(shapeScreen, vp, jd) {
    const engine = window.WhiteboardInkEngine;
    if (!shapeScreen || !vp || !jd || !engine) return null;
    const toC = (p) => {
      const v = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
      return { x: v.x, y: v.y };
    };
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const out = engine.cloneShape(shapeScreen);
    if (out.start) out.start = toC(out.start);
    if (out.end) out.end = toC(out.end);
    if (typeof out.cx === 'number' && typeof out.cy === 'number') {
      const c = toC({ x: out.cx, y: out.cy });
      out.cx = c.x;
      out.cy = c.y;
    }
    if (typeof out.rx === 'number') out.rx /= scale;
    if (typeof out.ry === 'number') out.ry /= scale;
    if (typeof out.r === 'number') out.r /= scale;
    if (typeof out.headSize === 'number') out.headSize /= scale;
    if (typeof out.x === 'number' && typeof out.y === 'number') {
      const topLeft = toC({ x: out.x, y: out.y });
      out.x = topLeft.x;
      out.y = topLeft.y;
    }
    if (typeof out.w === 'number') out.w /= scale;
    if (typeof out.h === 'number') out.h /= scale;
    if (typeof out.depthX === 'number') out.depthX /= scale;
    if (typeof out.depthY === 'number') out.depthY /= scale;
    if (typeof out.height === 'number') out.height /= scale;
    if (out.center) out.center = toC(out.center);
    if (out.apex) out.apex = toC(out.apex);
    if (out.lastCircle) {
      const lc = toC({ x: out.lastCircle.cx, y: out.lastCircle.cy });
      out.lastCircle = { cx: lc.x, cy: lc.y, r: out.lastCircle.r / scale };
    }
    if (out.rightAngleMark && out.rightAngleMark.vertex) {
      out.rightAngleMark = {
        ...out.rightAngleMark,
        vertex: toC(out.rightAngleMark.vertex),
        size: (Number(out.rightAngleMark.size) || 10) / scale,
      };
    }
    if (Array.isArray(out.base)) out.base = out.base.map(toC);
    if (Array.isArray(out.vertices)) out.vertices = out.vertices.map(toC);
    if (Array.isArray(out.segments)) out.segments = out.segments.map((seg) => seg.map(toC));
    if (Array.isArray(out.alternatives)) {
      out.alternatives = out.alternatives
        .map((alt) => convertShapeScreenToCanvas(alt, vp, jd))
        .filter(Boolean);
    }
    if (out.origin) out.origin = toC(out.origin);
    if (typeof out.minX === 'number' && typeof out.minY === 'number') {
      const tl = toC({ x: out.minX, y: out.minY });
      const br = toC({ x: out.maxX, y: out.maxY });
      out.minX = tl.x;
      out.minY = tl.y;
      out.maxX = br.x;
      out.maxY = br.y;
    }
    return engine.recomputeAnchors(out);
  }

  /**
   * 为每支 js-draw PenTool 注入 OneNote 级能力：
   *  - 停顿 380ms 智能规整（直线/箭头/正圆/椭圆/三角形/四边形/圆弧）
   *  - 规整后不抬笔继续拖动实时橡皮筋微调
   *  - Shift 直拉 15° 锁角直线、虚拟直尺贴边划线、端点/圆心磁吸
   *  - 虚线笔自由绘制与图形虚线
   *  - 抬笔后 OneNote 乱划擦除
   */
  function enhancePenTool(tool, penIndex) {
    if (!tool || tool.__wbEnhanced) return;
    tool.__wbEnhanced = true;

    const origDown = tool.onPointerDown.bind(tool);
    const origMove = tool.onPointerMove.bind(tool);
    const origUp = tool.onPointerUp.bind(tool);
    const origCleanup = tool.postGestureCleanup.bind(tool);

    let session = null;
    let smoothedPressure = null;
    let lastRawScreenPt = null;
    let lastRawTime = 0;
    let velocityEma = 0;

    const resetPressureSmoothing = () => {
      smoothedPressure = null;
      lastRawScreenPt = null;
      lastRawTime = 0;
      velocityEma = 0;
    };

    // 覆盖 js-draw 内置 toStrokePoint：消除 0.3 轻压死区，使用针对高漫/Wacom 等 8192 级数位板校准的非线性压感曲线
    tool.toStrokePoint = function (pointer) {
      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const pressureOn = typeof tool.getPressureSensitivityEnabled === 'function'
        ? tool.getPressureSensitivityEnabled()
        : Boolean(cfg?.pressure);
      const multiplier = typeof tool.getPressureMultiplier === 'function'
        ? tool.getPressureMultiplier()
        : ((cfg?.thickness || 3) / Math.max(0.05, tool.editor?.viewport?.getScaleFactor?.() || 1));
      const color = (tool.style && tool.style.color) || hexToColor4(cfg?.color || '#1c242b', cfg?.alpha ?? 1);

      if (!pressureOn || cfg?.isHighlighter || !engine || typeof engine.computeStylusWidthFactor !== 'function') {
        return {
          pos: pointer.canvasPos,
          width: 0.5 * multiplier,
          color,
          time: pointer.timeStamp,
        };
      }

      const rawP = Number.isFinite(Number(pointer.pressure)) ? Number(pointer.pressure) : 0.5;
      const isPen = pointer.device === 0;
      const curScreen = pointer.screenPos ? { x: pointer.screenPos.x, y: pointer.screenPos.y } : null;
      const curTime = Number(pointer.timeStamp) || 0;
      if (curScreen && lastRawScreenPt && curTime > lastRawTime) {
        const dt = curTime - lastRawTime;
        if (dt >= 0.5 && dt <= 200) {
          const speed = engine.dist(lastRawScreenPt, curScreen) / dt;
          velocityEma = velocityEma > 0 ? (velocityEma * 0.55 + speed * 0.45) : speed;
        }
      }
      if (curScreen) lastRawScreenPt = curScreen;
      if (curTime > 0) lastRawTime = curTime;

      const tracker = getStylusTelemetry();
      const telState = tracker ? tracker.getState() : null;
      const hardwareLive = isPen && (Boolean(telState?.hasRealPressure) || Math.abs(rawP - 0.5) > 0.004);

      const activeNib = cfg?.nib || 'fountain';
      let factor;
      if (hardwareLive) {
        smoothedPressure = smoothedPressure === null ? rawP : (smoothedPressure * 0.42 + rawP * 0.58);
        factor = engine.computeStylusWidthFactor(smoothedPressure, {
          curve: state.pressureCurve,
          pressureEnabled: true,
          nib: activeNib,
          calibratedMin: telState?.calibratedMin ?? null,
          calibratedMax: telState?.calibratedMax ?? null,
        });
      } else if (state.velocityPressure || telState?.autoVelocityFallback) {
        factor = engine.computeStylusWidthFactor(0.5, {
          curve: state.pressureCurve,
          useVelocity: true,
          velocityPxPerMs: velocityEma,
          pressureEnabled: true,
          nib: activeNib,
        });
      } else {
        factor = 0.5;
      }

      return {
        pos: pointer.canvasPos,
        width: factor * multiplier,
        color,
        time: pointer.timeStamp,
      };
    };

    const ensureSessionAnchors = () => {
      if (!session) return [];
      if (Array.isArray(session.anchors)) return session.anchors;
      const cfg = state.penConfigs[penIndex];
      session.anchors = (cfg && cfg.snapAnchors) ? collectCanvasAnchorsInScreenSpace() : [];
      return session.anchors;
    };

    tool.__wbCanAcceptCoalesced = (pointerId) => {
      const cfg = state.penConfigs[penIndex];
      return Boolean(
        session
        && session.pointerId === pointerId
        && !session.rulerMode
        && !session.shiftLine
        && !session.snapped
        && cfg
        && cfg.shape === 'freehand'
        && !cfg.dashed
        && tool.builder
        && !(typeof tool.getInputMapper === 'function' && tool.getInputMapper())
      );
    };

    tool.__wbPushCoalescedPointer = (pointer) => {
      if (!tool.builder || !session || !pointer) return false;
      const engine = window.WhiteboardInkEngine;
      const pt = { x: pointer.screenPos.x, y: pointer.screenPos.y };
      const prev = session.lastCoalescedScreenPt || session.lastScreenPt;
      if (prev && engine && engine.dist(prev, pt) < 0.45) return false;
      session.lastCoalescedScreenPt = pt;
      session.lastScreenPt = pt;
      const rawPrev = session.rawScreenPts[session.rawScreenPts.length - 1];
      if (!rawPrev || (engine && engine.dist(rawPrev, pt) >= 2.2)) {
        session.rawScreenPts.push(pt);
        if (session.rawScreenPts.length > 600 && engine) {
          session.rawScreenPts = engine.resamplePolyline(session.rawScreenPts, 4);
        }
      }
      const strokePt = tool.toStrokePoint(pointer);
      tool.builder.addPoint(strokePt);
      tool.lastPoint = strokePt;
      return true;
    };

    const clearSessionTimers = () => {
      if (session && session.holdTimer) {
        clearTimeout(session.holdTimer);
        session.holdTimer = null;
      }
      if (state.activePenRawMove === handleRawDomMove) {
        state.activePenRawMove = null;
      }
      showActiveSnapRing(null);
    };

    const buildStrokeForScreenShape = (shapeScreen, cfg, color, widthCanvas, vp) => {
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      if (!jd || !engine || !shapeScreen) return null;
      const dashLen = Math.max(9, (cfg?.thickness || 3) * 3.1);
      const gapLen = Math.max(6, (cfg?.thickness || 3) * 2.2);
      const subpaths = engine.buildShapeSubpaths(shapeScreen, { dashLen, gapLen });
      return engine.buildJsDrawStrokeFromSubpaths(jd, vp, subpaths, {
        color,
        widthCanvas,
        isScreenSpace: true,
      });
    };

    const triggerHoldRecognition = () => {
      if (!session || session.snapped || !tool.builder) return;
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;
      if (!engine || !jd || !vp) return;

      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;

      if (session.rawPhysicalPt && session.rawScreenPts.length) {
        const tail = session.rawScreenPts[session.rawScreenPts.length - 1];
        if (engine.dist(tail, session.rawPhysicalPt) >= 4) {
          session.rawScreenPts.push({ ...session.rawPhysicalPt });
          session.lastScreenPt = { ...session.rawPhysicalPt };
        }
      }

      // #98 F: 收集画布近期线段作为标角上下文先验
      const collectContextSegmentsScreen = () => {
        const segs = [];
        for (const item of state.snappedShapeMap.values()) {
          const sh = item?.shapeScreen;
          if (!sh) continue;
          if ((sh.kind === 'line' || sh.kind === 'arrow') && sh.start && sh.end) {
            const p0 = vp.canvasToScreen(jd.Vec2.of(sh.start.x, sh.start.y));
            const p1 = vp.canvasToScreen(jd.Vec2.of(sh.end.x, sh.end.y));
            segs.push({ start: { x: p0.x, y: p0.y }, end: { x: p1.x, y: p1.y } });
          } else if (!sh.open && Array.isArray(sh.vertices) && sh.vertices.length >= 3) {
            for (let vi = 0; vi < sh.vertices.length; vi += 1) {
              const va = sh.vertices[vi];
              const vb = sh.vertices[(vi + 1) % sh.vertices.length];
              const p0 = vp.canvasToScreen(jd.Vec2.of(va.x, va.y));
              const p1 = vp.canvasToScreen(jd.Vec2.of(vb.x, vb.y));
              segs.push({ start: { x: p0.x, y: p0.y }, end: { x: p1.x, y: p1.y } });
            }
          }
        }
        return segs;
      };

      // #102 B: 两笔交叉叉号 × 识别（不要求闭合，优先于单笔闭合分支）
      let recognized = null;
      let consumedPrevElement = null;
      const prevFree = state.lastFreehandStroke;
      if (
        prevFree
        && prevFree.element
        && Date.now() - (prevFree.createdAt || 0) <= 4500
        && Array.isArray(prevFree.screenPts)
        && prevFree.screenPts.length >= 2
        && typeof engine.recognizeMultiStroke === 'function'
      ) {
        const liveElems = tool.editor?.image?.getAllElements?.() || [];
        if (liveElems.includes(prevFree.element)) {
          const crossMatch = engine.recognizeMultiStroke([prevFree.screenPts, session.rawScreenPts]);
          if (crossMatch && crossMatch.kind === 'cross') {
            recognized = crossMatch;
            consumedPrevElement = prevFree.element;
          }
        }
      }

      if (!recognized) {
        recognized = engine.recognizeShape(session.rawScreenPts, {
          minDimPx: 28,
          contextSegments: collectContextSegmentsScreen(),
        });
      }
      if (!recognized) return;

      session.multiStrokeConsumedElement = consumedPrevElement;
      recognized.dashed = Boolean(cfg.dashed);

      // 直线/箭头起止端点磁吸
      if (cfg.snapAnchors && (recognized.kind === 'line' || recognized.kind === 'arrow')) {
        const anchors = ensureSessionAnchors();
        if (anchors.length) {
          const sSnap = engine.findNearestAnchor(recognized.start, anchors, 14);
          const eSnap = engine.findNearestAnchor(recognized.end, anchors, 14);
          if (sSnap) recognized.start = { x: sSnap.x, y: sSnap.y };
          if (eSnap) {
            recognized.end = { x: eSnap.x, y: eSnap.y };
            showActiveSnapRing(eSnap);
          }
          engine.recomputeAnchors(recognized);
        }
      }

      const stroke = buildStrokeForScreenShape(recognized, cfg, session.color, session.widthCanvas, vp);
      if (!stroke || stroke.getBBox().area <= 0) return;

      session.snapped = true;
      session.baseShape = engine.cloneShape(recognized);
      session.currentShape = recognized;
      session.holdAnchorPt = { ...session.lastScreenPt };
      tool.autocorrectedShape = stroke;
      tool.lastAutocorrectedShape = stroke;
      tool.previewStroke();

      const lastPt = session.lastScreenPt;
      triggerFxRipple(lastPt.x, lastPt.y, cfg.color || '#157a5e');
    };

    const scheduleHoldCheck = (delayMs) => {
      if (!session || session.holdTimer) return;
      session.holdTimer = setTimeout(() => {
        if (!session || session.snapped) return;
        const remaining = (session.holdDelayMs || 750) - (Date.now() - (session.lastHoldMoveAt || 0));
        if (remaining > 0) {
          session.holdTimer = null;
          scheduleHoldCheck(remaining);
          return;
        }
        session.holdTimer = null;
        triggerHoldRecognition();
      }, Math.max(0, delayMs));
    };
    const armHoldTimer = (originPt) => {
      if (!session || session.snapped || session.rulerMode || session.shiftLine) return;
      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;
      session.holdOrigin = originPt ? { ...originPt } : { ...session.lastScreenPt };
      session.lastHoldMoveAt = Date.now();
      session.holdDelayMs = Math.max(400, Number(state.holdDelayMs) || 750);
      // 连续书写时只更新“最后一次移动”时间，定时器到点后再按剩余停顿续约，
      // 避免每次 pointermove 都 clearTimeout + setTimeout。
      scheduleHoldCheck(session.holdDelayMs);
    };

    // 原始 DOM pointermove 回调：绕过防抖弹簧滞后，用 7px 严格静止半径防止慢画三角函数/曲线误触发
    const handleRawDomMove = (rawPt) => {
      if (!session || session.snapped || session.rulerMode || session.shiftLine) return;
      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;
      const engine = window.WhiteboardInkEngine;
      if (!engine) return;
      session.rawPhysicalPt = rawPt;
      session.hasRawDomMove = true;
      if (!session.rawHoldOrigin || engine.dist(session.rawHoldOrigin, rawPt) > 7 || !session.holdTimer) {
        session.rawHoldOrigin = rawPt;
        armHoldTimer(rawPt);
      }
    };

    tool.onPointerDown = function (evt) {
      hideSnapPill();
      clearSessionTimers();

      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;
      const cur = evt?.current;

      // 虚拟直尺贴边判定（刻度条已透传，贴尺边或尺外 30px 内均可直接吸附拉直线）
      let rulerSnap = null;
      if (cur && cfg && cfg.shape === 'freehand' && state.ruler.visible && engine && vp && jd) {
        const proj = engine.projectPointOntoRulerEdge(
          { x: cur.screenPos.x, y: cur.screenPos.y },
          state.ruler,
          { snapBandPx: 30, paddingPx: 14 },
        );
        if (proj) {
          rulerSnap = proj;
          const snappedCanvas = vp.screenToCanvas(jd.Vec2.of(proj.x, proj.y));
          evt = {
            ...evt,
            current: cur.withScreenPosition
              ? cur.withScreenPosition(jd.Vec2.of(proj.x, proj.y), vp)
              : { ...cur, screenPos: jd.Vec2.of(proj.x, proj.y), canvasPos: snappedCanvas },
          };
        }
      }

      const accepted = (() => {
        resetPressureSmoothing();
        return origDown(evt);
      })();
      if (!accepted || !cur || !vp || !jd) return accepted;

      const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
      const startScreen = rulerSnap
        ? { x: rulerSnap.x, y: rulerSnap.y }
        : { x: cur.screenPos.x, y: cur.screenPos.y };
      const needEagerAnchors = Boolean(cfg && cfg.snapAnchors && (state.keyHold.shift || cfg.shape === 'line' || cfg.shape === 'arrow'));
      const anchors = needEagerAnchors ? collectCanvasAnchorsInScreenSpace() : null;
      let snappedStart = startScreen;
      if (needEagerAnchors && anchors && anchors.length) {
        const hit = engine?.findNearestAnchor(startScreen, anchors, 14);
        if (hit) {
          snappedStart = { x: hit.x, y: hit.y };
          showActiveSnapRing(hit);
        }
      }

      session = {
        pointerId: cur.id,
        startedAt: Date.now(),
        startScreenPt: snappedStart,
        lastScreenPt: snappedStart,
        lastCoalescedScreenPt: snappedStart,
        rawScreenPts: [snappedStart],
        holdOrigin: snappedStart,
        holdTimer: null,
        snapped: false,
        baseShape: null,
        currentShape: null,
        holdAnchorPt: null,
        rulerMode: Boolean(rulerSnap),
        rulerEdge: rulerSnap ? rulerSnap.edge : null,
        shiftLine: Boolean(state.keyHold.shift && cfg && cfg.shape === 'freehand' && !rulerSnap),
        anchors,
        color: hexToColor4(cfg?.color || '#1c242b', cfg?.alpha ?? 1),
        widthCanvas: Math.max(0.8, (cfg?.thickness || 3) / scale),
      };
      state.activePenRawMove = handleRawDomMove;
      // 落笔瞬间立即预览起笔墨点，消除小数点/轻点顿笔时的“落笔空白感”
      if (cfg && cfg.shape === 'freehand' && !cfg.dashed && !rulerSnap && !session.shiftLine && typeof tool.previewStroke === 'function') {
        tool.previewStroke();
      }
      return accepted;
    };

    tool.onPointerMove = function (evt) {
      const cur = evt?.current;
      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;

      if (!session || !cur || cur.id !== session.pointerId || !tool.builder || !engine || !jd || !vp) {
        return origMove(evt);
      }

      let pt = { x: cur.screenPos.x, y: cur.screenPos.y };

      // 1. 虚拟直尺贴边划线模式：起笔锁边，实时拉出绝对贴边的直线（支持实线与虚线）
      if (session.rulerMode && state.ruler.visible) {
        const proj = engine.projectPointOntoRulerEdge(pt, state.ruler, {
          forceEdge: session.rulerEdge,
          paddingPx: 28,
        });
        if (proj) pt = { x: proj.x, y: proj.y };
        session.lastScreenPt = pt;
        const shape = engine.recomputeAnchors({
          kind: 'line',
          label: '直尺直线',
          start: session.startScreenPt,
          end: pt,
          dashed: Boolean(cfg?.dashed),
        });
        const stroke = buildStrokeForScreenShape(shape, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = shape;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 2. Shift 按住直拉直线模式（锁 15° 角 + 端点磁吸）
      if (session.shiftLine) {
        let targetPt = pt;
        let snapHit = null;
        if (cfg?.snapAnchors) {
          const anchors = ensureSessionAnchors();
          if (anchors.length) {
            snapHit = engine.findNearestAnchor(pt, anchors, 14);
            if (snapHit) targetPt = { x: snapHit.x, y: snapHit.y };
          }
        }
        const snapped = snapHit
          ? { start: session.startScreenPt, end: targetPt }
          : engine.snapSegmentAngle(session.startScreenPt, targetPt, { forceStepDeg: 15 });
        showActiveSnapRing(snapHit);
        session.lastScreenPt = snapped.end;
        const shape = engine.recomputeAnchors({
          kind: 'line',
          label: '直线',
          start: snapped.start,
          end: snapped.end,
          dashed: Boolean(cfg?.dashed),
        });
        const stroke = buildStrokeForScreenShape(shape, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = shape;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 3. 停顿已规整后不抬笔继续拖动 → 橡皮筋实时微调（绝不取消规整！）
      if (session.snapped && session.baseShape) {
        let dragPt = pt;
        let snapHit = null;
        if (cfg?.snapAnchors && (session.baseShape.kind === 'line' || session.baseShape.kind === 'arrow')) {
          const anchors = ensureSessionAnchors();
          if (anchors.length) {
            snapHit = engine.findNearestAnchor(pt, anchors, 14);
            if (snapHit) dragPt = { x: snapHit.x, y: snapHit.y };
          }
        }
        showActiveSnapRing(snapHit);
        const adjusted = engine.adjustShapeWithPointer(
          session.baseShape,
          session.holdAnchorPt,
          dragPt,
          { shiftHeld: Boolean(state.keyHold.shift) },
        );
        if (snapHit && (adjusted.kind === 'line' || adjusted.kind === 'arrow')) {
          adjusted.end = { x: snapHit.x, y: snapHit.y };
          engine.recomputeAnchors(adjusted);
        }
        const stroke = buildStrokeForScreenShape(adjusted, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = adjusted;
          session.lastScreenPt = dragPt;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 4. 正常自由书写路径记录 + 380ms 静止检测
      const prev = session.rawScreenPts[session.rawScreenPts.length - 1];
      if (!prev || engine.dist(prev, pt) >= 2.2) {
        session.rawScreenPts.push(pt);
        if (session.rawScreenPts.length > 600) {
          session.rawScreenPts = engine.resamplePolyline(session.rawScreenPts, 4);
        }
      }
      session.lastScreenPt = pt;

      if (cfg && cfg.autocorrect && cfg.shape === 'freehand' && !session.hasRawDomMove) {
        const movedFromHold = engine.dist(session.holdOrigin, pt);
        if (movedFromHold > 7 || !session.holdTimer) {
          armHoldTimer(pt);
        }
      }

      // 虚线自由书写实时预览
      if (cfg && cfg.dashed && cfg.shape === 'freehand' && session.rawScreenPts.length >= 2) {
        const dashStroke = engine.buildDashedFreehandStroke(jd, vp, session.rawScreenPts, {
          color: session.color,
          widthCanvas: session.widthCanvas,
          dashPx: Math.max(9, cfg.thickness * 3.1),
          gapPx: Math.max(6, cfg.thickness * 2.2),
        });
        if (dashStroke) {
          tool.autocorrectedShape = dashStroke;
          tool.previewStroke();
          return;
        }
      }

      return origMove(evt);
    };

    tool.onPointerUp = function (evt) {
      const curSession = session;
      clearSessionTimers();

      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;

      if (!curSession || !evt?.current || evt.current.id !== curSession.pointerId) {
        session = null;
        return origUp(evt);
      }

      const durationMs = Date.now() - curSession.startedAt;
      let rawFreehandStroke = null;
      if (curSession.snapped) {
        try {
          if (cfg && cfg.dashed && engine && jd && vp && curSession.rawScreenPts.length >= 2) {
            rawFreehandStroke = engine.buildDashedFreehandStroke(jd, vp, curSession.rawScreenPts, {
              color: curSession.color,
              widthCanvas: curSession.widthCanvas,
              dashPx: Math.max(9, cfg.thickness * 3.1),
              gapPx: Math.max(6, cfg.thickness * 2.2),
            });
          } else if (tool.builder) {
            rawFreehandStroke = tool.builder.build();
          }
        } catch (_) {
          rawFreehandStroke = null;
        }
      }

      const finalSnappedStroke = (curSession.snapped || curSession.rulerMode || curSession.shiftLine)
        ? tool.autocorrectedShape
        : null;

      // 自由虚线笔落定
      if (!finalSnappedStroke && cfg && cfg.dashed && cfg.shape === 'freehand' && engine && jd && vp && curSession.rawScreenPts.length >= 2) {
        const dashedFinal = engine.buildDashedFreehandStroke(jd, vp, curSession.rawScreenPts, {
          color: curSession.color,
          widthCanvas: curSession.widthCanvas,
          dashPx: Math.max(9, cfg.thickness * 3.1),
          gapPx: Math.max(6, cfg.thickness * 2.2),
        });
        if (dashedFinal) {
          tool.autocorrectedShape = dashedFinal;
          tool.lastAutocorrectedShape = dashedFinal;
        }
      }

      const beforeElems = tool.editor?.image?.getAllElements?.() || [];
      const ret = origUp(evt);
      session = null;

      // 刚提交的笔迹元素
      const afterElems = tool.editor?.image?.getAllElements?.() || [];
      const newlyAdded = finalSnappedStroke || (afterElems.length > beforeElems.length ? afterElems[afterElems.length - 1] : null);

      // A. 若为智能规整图形 / 直尺线 / Shift 直线：静默记录几何锚点与右键微调元数据（不自动弹浮条打断后续书写）
      if ((curSession.snapped || curSession.rulerMode || curSession.shiftLine) && curSession.currentShape && newlyAdded && vp && jd) {
        state.lastConsumedInkAt = Date.now();
        const shapeCanvas = convertShapeScreenToCanvas(curSession.currentShape, vp, jd);
        if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
          state.shapeAnchorMap.set(newlyAdded.getId(), shapeCanvas.anchors);
        }
        if (shapeCanvas) {
          const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
          const consumedPrev = curSession.multiStrokeConsumedElement || null;
          state.lastFreehandStroke = null;
          const entry = registerSnappedShape({
            element: newlyAdded,
            rawStroke: curSession.snapped && !consumedPrev ? rawFreehandStroke : null,
            rawElements: consumedPrev ? [consumedPrev, rawFreehandStroke].filter(Boolean) : null,
            shapeScreen: shapeCanvas,
            color: curSession.color,
            widthCanvas: curSession.widthCanvas,
            dashLen: Math.max(9, (cfg?.thickness || 3) * 3.1) / scale,
            gapLen: Math.max(6, (cfg?.thickness || 3) * 2.2) / scale,
          });
          if (consumedPrev && tool.editor && jd.Erase) {
            const liveElems = tool.editor.image?.getAllElements?.() || [];
            if (liveElems.includes(consumedPrev)) tool.editor.dispatch(new jd.Erase([consumedPrev]));
          }
          if (shapeCanvas.kind === 'arrow' && shapeCanvas.mildFlick) {
            showToast('已识别为向量 · 若要直线按 Ctrl+Z', 'info', 2600);
          } else if (shapeCanvas.kind === 'arc' && shapeCanvas.angleContext) {
            showToast('已识别为标角弧（角 1 / 角 2 / 角 3）· 右键可微调', 'info', 2400);
          }
          if (entry && shapeCanvas.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
            schedulePerpendicularAxesCheck(entry);
          } else if (entry && shapeCanvas.kind === 'line') {
            tryUpgradeToInscribedPolygon(entry);
          }
        }
        return ret;
      }

      // B. 若为正常自由书写且开启了「划拉擦除」：检查是否触发 OneNote 涂抹擦除
      if (newlyAdded && curSession.rawScreenPts.length >= 2) {
        state.lastFreehandStroke = {
          element: newlyAdded,
          screenPts: curSession.rawScreenPts.slice(),
          createdAt: Date.now(),
        };
      }
      if (cfg && cfg.scratchErase && !cfg.isHighlighter && cfg.shape === 'freehand' && !cfg.dashed && newlyAdded) {
        tryScratchEraseAfterFreehand(curSession.rawScreenPts, durationMs, newlyAdded);
      }
      return ret;
    };

    tool.postGestureCleanup = function () {
      clearSessionTimers();
      resetPressureSmoothing();
      session = null;
      return origCleanup();
    };
  }

  // ------------------------- 60/120fps 激光笔 + 磁吸光圈 + 动效 Canvas -------------------------

  function resizeLaserCanvas() {
    const canvas = els.laserCanvas;
    const stage = els.canvasStage;
    if (!canvas || !stage) return;
    const w = Math.max(1, stage.clientWidth || 1);
    const h = Math.max(1, stage.clientHeight || 1);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
  }

  function ensureLaserLoop() {
    if (state.laserState.rafId) return;
    state.laserState.rafId = window.requestAnimationFrame(renderLaserFrame);
  }

  function renderLaserFrame(now) {
    state.laserState.rafId = 0;
    const canvas = els.laserCanvas;
    if (!canvas) return;
    resizeLaserCanvas();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    let keepRunning = false;
    const ls = state.laserState;
    const isLaserActive = state.activeTool === 'laser';
    const laserColor = state.laserConfig.color || '#ef4444';

    // 1. 聚光灯模式（轻压暗周边，圆形亮斑聚焦讲解区）
    if (isLaserActive && state.laserConfig.mode === 'spotlight' && ls.hoverPt) {
      keepRunning = true;
      const r = ls.spotlightRadius || 118;
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.44)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-out';
      const grad = ctx.createRadialGradient(ls.hoverPt.x, ls.hoverPt.y, r * 0.72, ls.hoverPt.x, ls.hoverPt.y, r * 1.12);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(ls.hoverPt.x, ls.hoverPt.y, r * 1.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 亮斑边缘微光圈
      ctx.save();
      ctx.strokeStyle = laserColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ls.hoverPt.x, ls.hoverPt.y, r * 0.94, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. 激光拖尾光点（trail 模式）
    const trailLifetime = 760;
    if (ls.trailPoints.length) {
      ls.trailPoints = ls.trailPoints.filter((p) => now - p.t < trailLifetime);
      if (ls.trailPoints.length >= 2) {
        keepRunning = true;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < ls.trailPoints.length; i += 1) {
          const p0 = ls.trailPoints[i - 1];
          const p1 = ls.trailPoints[i];
          if (p1.breakBefore) continue;
          const life = Math.max(0, 1 - (now - p1.t) / trailLifetime);
          if (life <= 0) continue;
          ctx.strokeStyle = p1.color || laserColor;
          ctx.globalAlpha = life * 0.34;
          ctx.lineWidth = 10 * life + 2;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();

          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = life * 0.85;
          ctx.lineWidth = 3.2 * life + 0.8;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (ls.trailPoints.length) keepRunning = true;
    }

    // 3. 激光滞留圈画（linger 模式：停留 1.8s 后 0.7s 平滑淡出）
    if (ls.lingerStrokes.length) {
      const holdMs = 1800;
      const fadeMs = 700;
      ls.lingerStrokes = ls.lingerStrokes.filter((st) => !st.endedAt || now - st.endedAt < holdMs + fadeMs);
      if (ls.lingerStrokes.length) {
        keepRunning = true;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let s = 0; s < ls.lingerStrokes.length; s += 1) {
          const st = ls.lingerStrokes[s];
          if (st.points.length < 2) continue;
          let alpha = 1;
          if (st.endedAt) {
            const elapsed = now - st.endedAt;
            if (elapsed > holdMs) alpha = Math.max(0, 1 - (elapsed - holdMs) / fadeMs);
          }
          if (alpha <= 0.01) continue;
          ctx.beginPath();
          ctx.moveTo(st.points[0].x, st.points[0].y);
          for (let i = 1; i < st.points.length; i += 1) {
            ctx.lineTo(st.points[i].x, st.points[i].y);
          }
          ctx.strokeStyle = st.color || laserColor;
          ctx.globalAlpha = alpha * 0.34;
          ctx.lineWidth = 12;
          ctx.stroke();

          ctx.globalAlpha = alpha * 0.92;
          ctx.lineWidth = 4.2;
          ctx.stroke();

          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = alpha * 0.75;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 激光笔当前光斑头
    if (isLaserActive && state.laserConfig.mode !== 'spotlight' && ls.hoverPt) {
      keepRunning = true;
      const pt = ls.hoverPt;
      ctx.save();
      const halo = ctx.createRadialGradient(pt.x, pt.y, 1, pt.x, pt.y, ls.pointerDown ? 18 : 13);
      halo.addColorStop(0, laserColor);
      halo.addColorStop(0.45, `${laserColor}66`);
      halo.addColorStop(1, `${laserColor}00`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, ls.pointerDown ? 18 : 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, ls.pointerDown ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. 端点/圆心磁吸光圈
    if (state.activeSnapRing) {
      const sr = state.activeSnapRing;
      keepRunning = true;
      ctx.save();
      ctx.strokeStyle = '#157a5e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sr.x, sr.y, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(21, 122, 94, 0.24)';
      ctx.beginPath();
      ctx.arc(sr.x, sr.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 5. 垂直插空目标预览虚线框
    if (state.spaceDrag.active && state.spaceDrag.targets.length && state.editor?.viewport && window.jsdraw?.Vec2) {
      keepRunning = true;
      const dyScreen = state.spaceDrag.curScreenY - state.spaceDrag.startScreenY;
      const vp = state.editor.viewport;
      ctx.save();
      ctx.strokeStyle = 'rgba(21, 122, 94, 0.55)';
      ctx.fillStyle = 'rgba(21, 122, 94, 0.06)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.25;
      for (let i = 0; i < Math.min(40, state.spaceDrag.targets.length); i += 1) {
        const b = state.spaceDrag.targets[i].getBBox?.();
        if (!b) continue;
        const tl = vp.canvasToScreen(window.jsdraw.Vec2.of(b.x, b.y));
        const br = vp.canvasToScreen(window.jsdraw.Vec2.of(b.x + b.w, b.y + b.h));
        ctx.fillRect(tl.x, tl.y + dyScreen, Math.max(4, br.x - tl.x), Math.max(4, br.y - tl.y));
        ctx.strokeRect(tl.x, tl.y + dyScreen, Math.max(4, br.x - tl.x), Math.max(4, br.y - tl.y));
      }
      ctx.restore();
    }

    // 5b. 右键选中 / 拖动规整图形或坐标系时的柔和高亮轮廓
    const dragHighlightEntry = state.shapeDrag?.active && state.shapeDrag.moved ? state.shapeDrag.entry : null;
    const staticHighlightEntry = !dragHighlightEntry ? getActiveMovableShapeEntry() : null;
    const highlightEntry = dragHighlightEntry || staticHighlightEntry;
    if (highlightEntry?.shapeScreen && state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const liveElems = state.editor.image?.getAllElements?.() || [];
      const isLiveOrDetached = Boolean(dragHighlightEntry) || liveElems.includes(highlightEntry.element);
      if (isLiveOrDetached) {
        const vp = state.editor.viewport;
        const jd = window.jsdraw;
        const engine = window.WhiteboardInkEngine;
        const dxC = dragHighlightEntry ? (state.shapeDrag.dxCanvas || 0) : 0;
        const dyC = dragHighlightEntry ? (state.shapeDrag.dyCanvas || 0) : 0;
        const renderArea = els.canvasHost?.querySelector('.imageEditorRenderArea');
        const hitRect = (renderArea || els.canvasStage)?.getBoundingClientRect?.();
        const stageRect = els.canvasStage?.getBoundingClientRect?.();
        const offX = hitRect && stageRect ? (hitRect.left - stageRect.left) : 0;
        const offY = hitRect && stageRect ? (hitRect.top - stageRect.top) : 0;
        const toStage = (ptCanvas) => {
          const sp = vp.canvasToScreen(jd.Vec2.of(ptCanvas.x + dxC, ptCanvas.y + dyC));
          return { x: sp.x + offX, y: sp.y + offY };
        };

        const shape = highlightEntry.shapeScreen;
        ctx.save();
        ctx.strokeStyle = dragHighlightEntry
          ? 'rgba(21, 122, 94, 0.82)'
          : (state.armedShapeMoveEntry ? 'rgba(21, 122, 94, 0.78)' : 'rgba(21, 122, 94, 0.56)');
        ctx.fillStyle = dragHighlightEntry ? 'rgba(21, 122, 94, 0.08)' : 'rgba(21, 122, 94, 0.045)';
        ctx.lineWidth = dragHighlightEntry ? 1.8 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (shape.kind === 'axes' && typeof shape.minX === 'number' && typeof shape.maxX === 'number') {
          const tl = toStage({ x: shape.minX, y: shape.minY });
          const br = toStage({ x: shape.maxX, y: shape.maxY });
          const pad = 10;
          ctx.fillRect(tl.x - pad, tl.y - pad, Math.max(8, br.x - tl.x) + pad * 2, Math.max(8, br.y - tl.y) + pad * 2);
          ctx.strokeRect(tl.x - pad, tl.y - pad, Math.max(8, br.x - tl.x) + pad * 2, Math.max(8, br.y - tl.y) + pad * 2);
          if (shape.origin) {
            const oPt = toStage(shape.origin);
            ctx.setLineDash([]);
            ctx.fillStyle = 'rgba(21, 122, 94, 0.85)';
            ctx.beginPath();
            ctx.arc(oPt.x, oPt.y, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          const solidShape = { ...shape, dashed: false, dashedBackHalf: false };
          const subpaths = engine.buildShapeSubpaths(solidShape);
          const isClosed = shape.kind === 'circle' || shape.kind === 'ellipse' || (Array.isArray(shape.vertices) && shape.vertices.length >= 3);
          for (let i = 0; i < subpaths.length; i += 1) {
            const pts = subpaths[i]?.points;
            if (!Array.isArray(pts) || pts.length < 2) continue;
            ctx.beginPath();
            const first = toStage(pts[0]);
            ctx.moveTo(first.x, first.y);
            for (let j = 1; j < pts.length; j += 1) {
              const sp = toStage(pts[j]);
              ctx.lineTo(sp.x, sp.y);
            }
            if (isClosed) {
              ctx.closePath();
              ctx.fill();
            }
            ctx.stroke();
          }
          if (dragHighlightEntry && state.keyHold.shift && state.shapeDrag.startCanvas && state.shapeDrag.curCanvas) {
            const s0 = vp.canvasToScreen(jd.Vec2.of(state.shapeDrag.startCanvas.x, state.shapeDrag.startCanvas.y));
            const s1 = vp.canvasToScreen(jd.Vec2.of(state.shapeDrag.curCanvas.x, state.shapeDrag.curCanvas.y));
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = 'rgba(21, 122, 94, 0.42)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(s0.x + offX, s0.y + offY);
            ctx.lineTo(s1.x + offX, s1.y + offY);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // 5c. #87 P0 参数化几何控制手柄、拖拽实时预览与 A/B/C 顶点字母标注
    if (state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const vp = state.editor.viewport;
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      const renderArea = els.canvasHost?.querySelector('.imageEditorRenderArea');
      const hitRect = (renderArea || els.canvasStage)?.getBoundingClientRect?.();
      const stageRect = els.canvasStage?.getBoundingClientRect?.();
      const offX = hitRect && stageRect ? (hitRect.left - stageRect.left) : 0;
      const offY = hitRect && stageRect ? (hitRect.top - stageRect.top) : 0;
      const toStageP = (ptCanvas) => {
        const sp = vp.canvasToScreen(jd.Vec2.of(ptCanvas.x, ptCanvas.y));
        return { x: sp.x + offX, y: sp.y + offY };
      };
      const liveSetP = new Set(state.editor.image?.getAllElements?.() || []);

      // 渲染所有开启了 showLabels 的规整图形顶点字母（A / B / C …）
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (const entry of state.snappedShapeMap.values()) {
        if (!entry?.element || !liveSetP.has(entry.element) || !entry.shapeScreen?.showLabels) continue;
        const sh = (state.paramHandleDrag?.active && state.paramHandleDrag.entry === entry && state.paramHandleDrag.previewShape)
          ? state.paramHandleDrag.previewShape
          : entry.shapeScreen;
        const verts = sh.kind === 'inscribedPolygon'
          ? engine.inscribedPolygonVertices(sh)
          : (Array.isArray(sh.vertices) ? sh.vertices : []);
        if (verts.length < 2) continue;
        const cx = verts.reduce((s, v) => s + v.x, 0) / verts.length;
        const cy = verts.reduce((s, v) => s + v.y, 0) / verts.length;
        const cStage = toStageP({ x: cx, y: cy });
        ctx.save();
        ctx.font = '600 13px "Cambria Math", "Times New Roman", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        verts.forEach((v, idx) => {
          const sv = toStageP(v);
          const vx = sv.x - cStage.x;
          const vy = sv.y - cStage.y;
          const len = Math.max(1, Math.hypot(vx, vy));
          const lx = sv.x + (vx / len) * 16;
          const ly = sv.y + (vy / len) * 16;
          const ch = (Array.isArray(sh.vertexLabels) && sh.vertexLabels[idx])
            ? sh.vertexLabels[idx]
            : letters[idx % letters.length];
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.beginPath();
          ctx.arc(lx, ly, ch.length > 1 ? 10 : 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.fillText(ch, lx, ly + 0.5);
        });
        ctx.restore();
      }

      // 渲染当前活跃参数化图形的交互控制点（+ 拖拽时的实时虚线预览与吸附提示）
      const paramEntry = state.paramHandleDrag?.active ? state.paramHandleDrag.entry : getActiveParametricShapeEntry();
      if (paramEntry && engine.getParametricHandles) {
        const activeShape = (state.paramHandleDrag?.active && state.paramHandleDrag.previewShape)
          ? state.paramHandleDrag.previewShape
          : paramEntry.shapeScreen;
        if (state.paramHandleDrag?.active && state.paramHandleDrag.previewShape) {
          keepRunning = true;
          const previewSub = engine.buildShapeSubpaths({ ...activeShape, dashed: false, dashedBackHalf: false });
          ctx.save();
          ctx.strokeStyle = state.paramHandleDrag.degenerate ? '#dc2626' : '#157a5e';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 4]);
          previewSub.forEach((sp) => {
            const pts = sp?.points;
            if (!Array.isArray(pts) || pts.length < 2) return;
            ctx.beginPath();
            const p0 = toStageP(pts[0]);
            ctx.moveTo(p0.x, p0.y);
            for (let j = 1; j < pts.length; j += 1) {
              const pj = toStageP(pts[j]);
              ctx.lineTo(pj.x, pj.y);
            }
            ctx.stroke();
          });
          ctx.restore();
        }
        const handles = engine.getParametricHandles(activeShape);
        if (handles.length) {
          ctx.save();
          handles.forEach((h) => {
            const sp = toStageP(h);
            const isDraggingThis = state.paramHandleDrag?.active && state.paramHandleDrag.handleId === h.id;
            const r = isDraggingThis ? 7 : 5.5;
            const strokeCol = (state.paramHandleDrag?.degenerate && isDraggingThis) ? '#dc2626' : '#157a5e';
            if (h.role === 'inscribed-vertex') {
              // 受圆约束的半自由顶点（glider）：外细环 + 实心松绿圆点
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, r + 2.5, 0, Math.PI * 2);
              ctx.strokeStyle = 'rgba(21, 122, 94, 0.45)';
              ctx.lineWidth = 1.4;
              ctx.stroke();
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, r - 0.5, 0, Math.PI * 2);
              ctx.fillStyle = strokeCol;
              ctx.fill();
              ctx.lineWidth = 1.8;
              ctx.strokeStyle = '#ffffff';
              ctx.stroke();
            } else if (h.role === 'vertex') {
              // 自由顶点：空心方块 + 绿框（与受约束顶点一目了然区分）
              const side = r * 1.85;
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = strokeCol;
              ctx.lineWidth = isDraggingThis ? 2.4 : 2;
              ctx.fillRect(sp.x - side / 2, sp.y - side / 2, side, side);
              ctx.strokeRect(sp.x - side / 2, sp.y - side / 2, side, side);
            } else {
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
              ctx.fillStyle = h.role === 'center' ? '#ecfdf5' : '#ffffff';
              ctx.fill();
              ctx.lineWidth = isDraggingThis ? 2.4 : 2;
              ctx.strokeStyle = strokeCol;
              ctx.stroke();
              if (h.role === 'center') {
                ctx.beginPath();
                ctx.arc(sp.x, sp.y, 2, 0, Math.PI * 2);
                ctx.fillStyle = '#157a5e';
                ctx.fill();
              }
            }
          });
          if (state.paramHandleDrag?.active && (state.paramHandleDrag.hint || state.paramHandleDrag.degenerate)) {
            const dragH = handles.find((x) => x.id === state.paramHandleDrag.handleId) || handles[0];
            const sp = toStageP(dragH);
            const badge = state.paramHandleDrag.degenerate ? '顶点重合' : state.paramHandleDrag.hint;
            ctx.font = '600 11px system-ui, sans-serif';
            const tw = ctx.measureText(badge).width + 14;
            const bx = sp.x - tw / 2;
            const by = sp.y - 26;
            ctx.fillStyle = state.paramHandleDrag.degenerate ? '#dc2626' : '#157a5e';
            ctx.beginPath();
            ctx.roundRect ? ctx.roundRect(bx, by, tw, 20, 6) : ctx.fillRect(bx, by, tw, 20);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(badge, sp.x, by + 10);
          }
          ctx.restore();
        }
      }
      if (state.selectedSharedNodeId && state.sharedNodes.has(state.selectedSharedNodeId)) {
        const sn = state.sharedNodes.get(state.selectedSharedNodeId);
        const sp = toStageP({ x: sn.x, y: sn.y });
        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 10, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(55, 65, 81, 0.35)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#1f2933';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6. 规整脉冲波纹 & 划拉擦除纸屑消散粒子
    if (state.fxParticles.length) {
      state.fxParticles = state.fxParticles.filter((p) => now - p.bornAt < p.duration);
      if (state.fxParticles.length) {
        keepRunning = true;
        ctx.save();
        for (let i = 0; i < state.fxParticles.length; i += 1) {
          const p = state.fxParticles[i];
          const t = Math.max(0, Math.min(1, (now - p.bornAt) / p.duration));
          if (p.kind === 'ripple') {
            ctx.strokeStyle = p.color || '#157a5e';
            ctx.globalAlpha = (1 - t) * 0.72;
            ctx.lineWidth = 2.2 * (1 - t * 0.5);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 7 + t * 24, 0, Math.PI * 2);
            ctx.stroke();
          } else if (p.kind === 'crumb') {
            const sec = (now - p.bornAt) / 1000;
            const px = p.x + p.vx * sec;
            const py = p.y + p.vy * sec + 42 * sec * sec;
            ctx.fillStyle = '#64748b';
            ctx.globalAlpha = (1 - t) * 0.65;
            ctx.beginPath();
            ctx.arc(px, py, p.r * (1 - t * 0.5), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    ctx.restore();
    if (keepRunning) {
      state.laserState.rafId = window.requestAnimationFrame(renderLaserFrame);
    }
  }

  function setupLaserPointer() {
    const canvas = els.laserCanvas;
    if (!canvas) return;

    const getPt = (evt) => {
      const rect = canvas.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    canvas.addEventListener('pointerdown', (evt) => {
      if (state.activeTool !== 'laser') return;
      evt.preventDefault();
      closeToolPopover();
      const pt = getPt(evt);
      const ls = state.laserState;
      ls.pointerDown = true;
      ls.pointerId = evt.pointerId;
      ls.hoverPt = pt;
      state.isStrokeActive = true;
      try { canvas.setPointerCapture(evt.pointerId); } catch (_) {}

      const now = performance.now();
      if (state.laserConfig.mode === 'trail') {
        ls.trailPoints.push({ x: pt.x, y: pt.y, t: now, color: state.laserConfig.color, breakBefore: true });
      } else if (state.laserConfig.mode === 'linger') {
        const stroke = { color: state.laserConfig.color, points: [pt], endedAt: 0 };
        ls.activeLinger = stroke;
        ls.lingerStrokes.push(stroke);
      }
      ensureLaserLoop();
    });

    canvas.addEventListener('pointermove', (evt) => {
      if (state.activeTool !== 'laser') return;
      const pt = getPt(evt);
      const ls = state.laserState;
      ls.hoverPt = pt;
      if (ls.pointerDown && evt.pointerId === ls.pointerId) {
        const now = performance.now();
        if (state.laserConfig.mode === 'trail') {
          ls.trailPoints.push({ x: pt.x, y: pt.y, t: now, color: state.laserConfig.color });
          if (ls.trailPoints.length > 260) ls.trailPoints.shift();
        } else if (state.laserConfig.mode === 'linger' && ls.activeLinger) {
          const pts = ls.activeLinger.points;
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 2.5) {
            pts.push(pt);
          }
        }
      }
      ensureLaserLoop();
    });

    const endLaser = (evt) => {
      const ls = state.laserState;
      if (!ls.pointerDown || (evt && evt.pointerId !== ls.pointerId)) return;
      ls.pointerDown = false;
      ls.pointerId = null;
      state.isStrokeActive = false;
      if (ls.activeLinger) {
        ls.activeLinger.endedAt = performance.now();
        ls.activeLinger = null;
      }
      ensureLaserLoop();
      if (state.pendingPenSwitch) {
        queueMicrotask(() => flushPendingPenCycle());
      }
    };

    canvas.addEventListener('pointerup', endLaser);
    canvas.addEventListener('pointercancel', endLaser);
    canvas.addEventListener('pointerleave', () => {
      if (!state.laserState.pointerDown) {
        state.laserState.hoverPt = null;
      }
    });
    canvas.addEventListener('wheel', (evt) => {
      if (state.activeTool === 'laser' && state.laserConfig.mode === 'spotlight') {
        evt.preventDefault();
        const delta = evt.deltaY < 0 ? 14 : -14;
        state.laserState.spotlightRadius = Math.max(54, Math.min(280, (state.laserState.spotlightRadius || 118) + delta));
        ensureLaserLoop();
      }
    }, { passive: false });
  }

  // ------------------------- OneNote 垂直插空工具 -------------------------

  function syncInsertSpaceOverlay(visible) {
    if (!els.spaceGuide) return;
    els.spaceGuide.hidden = !visible;
    if (!visible) {
      state.spaceDrag.active = false;
      state.spaceDrag.targets = [];
      if (els.spaceBand) els.spaceBand.style.height = '0px';
    } else {
      const h = els.canvasStage?.clientHeight || 600;
      if (els.spaceLine) els.spaceLine.style.top = `${Math.round(h * 0.45)}px`;
      if (els.spaceBand) {
        els.spaceBand.style.top = `${Math.round(h * 0.45)}px`;
        els.spaceBand.style.height = '0px';
      }
      if (els.spaceBadge) els.spaceBadge.textContent = '↕ 按住上下拖动：下方笔迹同步腾空 / 收紧';
    }
  }

  function setupInsertSpaceOverlay() {
    if (!els.spaceGuide) return;
    const getRelY = (evt) => {
      const rect = els.canvasStage.getBoundingClientRect();
      return evt.clientY - rect.top;
    };

    els.spaceGuide.addEventListener('pointermove', (evt) => {
      if (state.activeTool !== 'space') return;
      const y = getRelY(evt);
      if (!state.spaceDrag.active) {
        if (els.spaceLine) els.spaceLine.style.top = `${Math.round(y)}px`;
        if (els.spaceBand) {
          els.spaceBand.style.top = `${Math.round(y)}px`;
          els.spaceBand.style.height = '0px';
        }
        return;
      }
      if (evt.pointerId !== state.spaceDrag.pointerId) return;
      state.spaceDrag.curScreenY = y;
      const dy = Math.round(y - state.spaceDrag.startScreenY);
      const top = Math.min(state.spaceDrag.startScreenY, y);
      const height = Math.abs(dy);
      if (els.spaceBand) {
        els.spaceBand.style.top = `${Math.round(top)}px`;
        els.spaceBand.style.height = `${Math.round(height)}px`;
      }
      if (els.spaceLine) els.spaceLine.style.top = `${Math.round(y)}px`;
      if (els.spaceBadge) {
        const count = state.spaceDrag.targets.length;
        if (dy >= 0) els.spaceBadge.textContent = `↓ 向下腾空 +${dy}px（移动 ${count} 笔）`;
        else els.spaceBadge.textContent = `↑ 向上收紧 ${dy}px（移动 ${count} 笔）`;
      }
      ensureLaserLoop();
    });

    els.spaceGuide.addEventListener('pointerdown', (evt) => {
      if (state.activeTool !== 'space' || !state.editor?.image || !state.editor?.viewport || !window.jsdraw?.Vec2) return;
      evt.preventDefault();
      closeToolPopover();
      const y = getRelY(evt);
      const vp = state.editor.viewport;
      const startCanvas = vp.screenToCanvas(window.jsdraw.Vec2.of(0, y));
      const allElems = state.editor.image.getAllElements();
      const targets = allElems.filter((el) => {
        if (!el) return false;
        if (typeof el.isBackground === 'function' && el.isBackground()) return false;
        if (isActualQuestionCardElement(el)) return false;
        const b = el.getBBox?.();
        if (!b) return false;
        return (b.y + b.h * 0.35) >= startCanvas.y;
      });
      state.spaceDrag = {
        active: true,
        pointerId: evt.pointerId,
        startScreenY: y,
        curScreenY: y,
        startCanvasY: startCanvas.y,
        targets,
      };
      try { els.spaceGuide.setPointerCapture(evt.pointerId); } catch (_) {}
      ensureLaserLoop();
    });

    const finishSpaceDrag = (evt) => {
      if (!state.spaceDrag.active || (evt && evt.pointerId !== state.spaceDrag.pointerId)) return;
      const drag = state.spaceDrag;
      const dyScreen = drag.curScreenY - drag.startScreenY;
      state.spaceDrag = { active: false, pointerId: null, startScreenY: 0, curScreenY: 0, startCanvasY: 0, targets: [] };
      if (els.spaceBand) els.spaceBand.style.height = '0px';
      if (els.spaceBadge) els.spaceBadge.textContent = '↕ 按住上下拖动：下方笔迹同步腾空 / 收紧';

      const editor = state.editor;
      const jd = window.jsdraw;
      if (Math.abs(dyScreen) < 6 || !drag.targets.length || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) {
        if (Math.abs(dyScreen) >= 6 && !drag.targets.length) {
          showToast('分界线下方没有可移动的手写笔迹', 'info', 1800);
        }
        return;
      }

      const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
      const dyCanvas = dyScreen / scale;
      const transform = jd.Mat33.translation(jd.Vec2.of(0, dyCanvas));
      const cmds = drag.targets
        .filter((el) => typeof el.transformBy === 'function')
        .map((el) => el.transformBy(transform));
      if (!cmds.length) return;
      editor.dispatch(jd.uniteCommands(cmds));

      // 同步更新受影响图形的磁吸锚点坐标与右键微调几何坐标
      drag.targets.forEach((el) => {
        const id = el.getId?.();
        if (id && state.shapeAnchorMap.has(id)) {
          state.shapeAnchorMap.set(
            id,
            state.shapeAnchorMap.get(id).map((a) => ({ ...a, y: a.y + dyCanvas })),
          );
        }
        if (id && state.snappedShapeMap.has(id)) {
          const entry = state.snappedShapeMap.get(id);
          translateShapeGeometry(entry.shapeScreen, 0, dyCanvas);
          entry.lastBBox = snapshotElementBBox(el);
        }
      });
      showToast(
        dyScreen > 0
          ? `已向下腾出空白（移动 ${cmds.length} 笔，Ctrl+Z 可还原）`
          : `已向上收紧留白（移动 ${cmds.length} 笔，Ctrl+Z 可还原）`,
        'info',
        2100,
      );
    };

    els.spaceGuide.addEventListener('pointerup', finishSpaceDrag);
    els.spaceGuide.addEventListener('pointercancel', finishSpaceDrag);
  }

  // ------------------------- 虚拟数学直尺 -------------------------

  function updateRulerTransform() {
    if (!els.ruler) return;
    const r = state.ruler;
    els.ruler.style.width = `${Math.round(r.length)}px`;
    els.ruler.style.height = `${Math.round(r.height)}px`;
    els.ruler.style.transform = `translate(${Math.round(r.cx - r.length / 2)}px, ${Math.round(r.cy - r.height / 2)}px) rotate(${r.angleDeg}deg)`;
    if (els.rulerAngle) {
      const displayDeg = Math.round(r.angleDeg * 10) / 10;
      els.rulerAngle.textContent = `${displayDeg}°`;
    }
  }

  function toggleRuler(force) {
    const next = typeof force === 'boolean' ? force : !state.ruler.visible;
    state.ruler.visible = next;
    if (next && !state.ruler.initialized && els.canvasStage) {
      state.ruler.cx = Math.round((els.canvasStage.clientWidth || 960) / 2);
      state.ruler.cy = Math.round((els.canvasStage.clientHeight || 640) * 0.54);
      state.ruler.angleDeg = 0;
      state.ruler.initialized = true;
    }
    if (els.ruler) els.ruler.hidden = !next;
    if (els.rulerBtn) {
      els.rulerBtn.classList.toggle('is-active', next);
      els.rulerBtn.setAttribute('aria-pressed', String(next));
    }
    syncAidsMenuIndicator();
    if (next) updateRulerTransform();
  }

  function setupVirtualRuler() {
    if (!els.ruler) return;
    let dragMode = null; // 'move' | 'rotate'
    let dragPointerId = null;
    let startClient = { x: 0, y: 0 };
    let startCenter = { cx: 0, cy: 0 };
    let startAngleDeg = 0;
    let startPointerAngle = 0;

    els.ruler.addEventListener('pointerdown', (evt) => {
      if (evt.target.closest('#wbRulerCloseBtn')) return;
      evt.preventDefault();
      evt.stopPropagation();
      const isRot = Boolean(evt.target.closest('[data-ruler-rotate]'));
      dragMode = isRot ? 'rotate' : 'move';
      dragPointerId = evt.pointerId;
      startClient = { x: evt.clientX, y: evt.clientY };
      startCenter = { cx: state.ruler.cx, cy: state.ruler.cy };
      startAngleDeg = state.ruler.angleDeg;
      const stageRect = els.canvasStage.getBoundingClientRect();
      startPointerAngle = Math.atan2(
        (evt.clientY - stageRect.top) - state.ruler.cy,
        (evt.clientX - stageRect.left) - state.ruler.cx,
      );
      els.ruler.classList.add('is-dragging');
      try { els.ruler.setPointerCapture(evt.pointerId); } catch (_) {}
    });

    els.ruler.addEventListener('pointermove', (evt) => {
      if (!dragMode || evt.pointerId !== dragPointerId) return;
      if (dragMode === 'move') {
        state.ruler.cx = startCenter.cx + (evt.clientX - startClient.x);
        state.ruler.cy = startCenter.cy + (evt.clientY - startClient.y);
      } else if (dragMode === 'rotate') {
        const stageRect = els.canvasStage.getBoundingClientRect();
        const curAng = Math.atan2(
          (evt.clientY - stageRect.top) - state.ruler.cy,
          (evt.clientX - stageRect.left) - state.ruler.cx,
        );
        const rawDeg = startAngleDeg + ((curAng - startPointerAngle) * 180) / Math.PI;
        state.ruler.angleDeg = window.WhiteboardInkEngine
          ? window.WhiteboardInkEngine.snapRulerAngleDeg(rawDeg, 3.5)
          : Math.round(rawDeg);
      }
      updateRulerTransform();
    });

    const endRulerDrag = (evt) => {
      if (!dragMode || (evt && evt.pointerId !== dragPointerId)) return;
      dragMode = null;
      dragPointerId = null;
      els.ruler.classList.remove('is-dragging');
    };
    els.ruler.addEventListener('pointerup', endRulerDrag);
    els.ruler.addEventListener('pointercancel', endRulerDrag);

    els.ruler.addEventListener('wheel', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      const step = evt.shiftKey ? 15 : 5;
      const raw = state.ruler.angleDeg + (evt.deltaY > 0 ? step : -step);
      state.ruler.angleDeg = window.WhiteboardInkEngine
        ? window.WhiteboardInkEngine.snapRulerAngleDeg(raw, 2)
        : raw;
      updateRulerTransform();
    }, { passive: false });

    if (els.rulerCloseBtn) {
      els.rulerCloseBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleRuler(false);
      });
    }
  }

  // ------------------------- 讲课渐进遮罩帘 -------------------------

  function renderCurtainPosition() {
    if (!els.curtain) return;
    const pct = Math.max(10, Math.min(90, Math.round(state.curtain.ratio * 100)));
    els.curtain.classList.toggle('is-bottom', state.curtain.side === 'bottom');
    els.curtain.classList.toggle('is-top', state.curtain.side === 'top');
    if (state.curtain.side === 'bottom') {
      els.curtain.style.top = `${pct}%`;
      els.curtain.style.bottom = '0px';
    } else {
      els.curtain.style.top = '0px';
      els.curtain.style.bottom = `${100 - pct}%`;
    }
  }

  function toggleCurtain(force) {
    const next = typeof force === 'boolean' ? force : !state.curtain.visible;
    state.curtain.visible = next;
    if (els.curtain) els.curtain.hidden = !next;
    if (els.curtainBtn) {
      els.curtainBtn.classList.toggle('is-active', next);
      els.curtainBtn.setAttribute('aria-pressed', String(next));
    }
    syncAidsMenuIndicator();
    if (next) renderCurtainPosition();
  }

  function setupClassroomCurtain() {
    if (!els.curtain || !els.curtainGrip) return;
    let dragging = false;
    let pointerId = null;

    els.curtainGrip.addEventListener('pointerdown', (evt) => {
      if (evt.target.closest('button')) return;
      evt.preventDefault();
      evt.stopPropagation();
      dragging = true;
      pointerId = evt.pointerId;
      try { els.curtainGrip.setPointerCapture(evt.pointerId); } catch (_) {}
    });

    els.curtainGrip.addEventListener('pointermove', (evt) => {
      if (!dragging || evt.pointerId !== pointerId || !els.canvasStage) return;
      const rect = els.canvasStage.getBoundingClientRect();
      const rel = (evt.clientY - rect.top) / Math.max(1, rect.height);
      state.curtain.ratio = Math.max(0.12, Math.min(0.88, rel));
      renderCurtainPosition();
    });

    const endDrag = (evt) => {
      if (!dragging || (evt && evt.pointerId !== pointerId)) return;
      dragging = false;
      pointerId = null;
    };
    els.curtainGrip.addEventListener('pointerup', endDrag);
    els.curtainGrip.addEventListener('pointercancel', endDrag);

    if (els.curtainFlipBtn) {
      els.curtainFlipBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        state.curtain.side = state.curtain.side === 'bottom' ? 'top' : 'bottom';
        renderCurtainPosition();
      });
    }
    if (els.curtainCloseBtn) {
      els.curtainCloseBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleCurtain(false);
      });
    }
  }

  // ------------------------- 套索魔法操作条（改色 / 复制 / 变虚线 / 存为解析图 / 删） -------------------------

  function hideLassoMagicBar() {
    state.lassoBarVisible = false;
    if (els.lassoBar) els.lassoBar.hidden = true;
  }

  function getActiveSelectedElements() {
    const selTool = state.tools.select;
    const box = selTool && selTool.selectionBox;
    if (!box || typeof box.getSelectedObjects !== 'function') return [];
    return box.getSelectedObjects().filter(Boolean);
  }

  function syncLassoMagicBar() {
    if (!els.lassoBar || !els.canvasStage || state.activeTool !== 'select') {
      hideLassoMagicBar();
      return;
    }
    const selTool = state.tools.select;
    const box = selTool && selTool.selectionBox;
    const elems = getActiveSelectedElements();
    if (!box || !elems.length) {
      hideLassoMagicBar();
      return;
    }
    const screenRegion = typeof box.getScreenRegion === 'function' ? box.getScreenRegion() : null;
    if (!screenRegion) {
      hideLassoMagicBar();
      return;
    }
    const imagesOnly = elems.length > 0 && elems.every((el) => isCanvasImageComponent(el));
    els.lassoBar.classList.toggle('is-images-only', imagesOnly);
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const barHalfW = imagesOnly ? 135 : 195;
    const centerX = screenRegion.x + screenRegion.w / 2;
    const left = Math.max(barHalfW, Math.min(stageW - barHalfW, centerX));
    const preferredTop = screenRegion.y - 30;
    const top = preferredTop >= 76 ? preferredTop : Math.min(stageH - 22, screenRegion.y + screenRegion.h + 46);

    els.lassoBar.style.left = `${Math.round(left)}px`;
    els.lassoBar.style.top = `${Math.round(top)}px`;
    els.lassoBar.hidden = false;
    state.lassoBarVisible = true;
    const pasteBtn = els.lassoBar.querySelector('button[data-lasso-action="paste"]');
    if (pasteBtn) {
      pasteBtn.hidden = !(state.canvasClipboard && Array.isArray(state.canvasClipboard.elements) && state.canvasClipboard.elements.length > 0);
    }
    if (elems.length === 1) {
      const singleId = elems[0]?.getId?.();
      const paramEntry = singleId ? state.snappedShapeMap.get(singleId) : null;
      if (paramEntry) {
        state.activeParamShapeEntry = paramEntry;
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
    }
  }

  function copyElementsToCanvasClipboard(elems) {
    const engine = window.WhiteboardInkEngine;
    if (!Array.isArray(elems) || !elems.length) return false;
    let union = null;
    const clonedElements = [];
    const clonedShapes = [];
    elems.forEach((el) => {
      if (!el || typeof el.clone !== 'function') return;
      const copy = el.clone();
      clonedElements.push(copy);
      const b = el.getBBox?.();
      if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
        union = union ? union.union(b) : b;
      }
      const origId = el.getId?.();
      const entry = origId ? state.snappedShapeMap.get(origId) : null;
      clonedShapes.push(
        entry && entry.shapeScreen && engine
          ? {
              shapeScreen: engine.cloneShape(entry.shapeScreen),
              color: entry.color,
              widthCanvas: entry.widthCanvas,
              dashLen: entry.dashLen,
              gapLen: entry.gapLen,
            }
          : null,
      );
    });
    if (!clonedElements.length || !union) return false;
    state.canvasClipboard = {
      elements: clonedElements,
      shapes: clonedShapes,
      unionBox: { x: union.x, y: union.y, w: union.w, h: union.h },
      copiedAt: Date.now(),
      pasteCount: 0,
    };
    const pasteBtn = els.lassoBar?.querySelector?.('button[data-lasso-action="paste"]');
    if (pasteBtn) pasteBtn.hidden = false;
    showToast(`已复制 ${clonedElements.length} 项，按 Ctrl+V 在鼠标位置粘贴`, 'info', 2000);
    return true;
  }

  function pasteCanvasClipboardAt(targetCanvasPt = null) {
    const clip = state.canvasClipboard;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!clip || !Array.isArray(clip.elements) || !clip.elements.length || !editor?.image || !editor?.viewport || !jd) {
      return false;
    }
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    let destCenter = targetCanvasPt;
    if (!destCenter || !Number.isFinite(destCenter.x) || !Number.isFinite(destCenter.y)) {
      if (state.lastPointerCanvas && Number.isFinite(state.lastPointerCanvas.x) && Number.isFinite(state.lastPointerCanvas.y)) {
        destCenter = { x: state.lastPointerCanvas.x, y: state.lastPointerCanvas.y };
      } else {
        const stageW = els.canvasStage?.clientWidth || 1000;
        const stageH = els.canvasStage?.clientHeight || 700;
        const c = vp.screenToCanvas(jd.Vec2.of(stageW / 2, stageH / 2));
        destCenter = { x: c.x, y: c.y };
      }
    }
    const srcCx = clip.unionBox.x + clip.unionBox.w / 2;
    const srcCy = clip.unionBox.y + clip.unionBox.h / 2;
    const jitter = (clip.pasteCount || 0) * (12 / scale);
    const dx = (destCenter.x - srcCx) + (Math.hypot(destCenter.x - srcCx, destCenter.y - srcCy) < 8 / scale ? (24 / scale + jitter) : 0);
    const dy = (destCenter.y - srcCy) + (Math.hypot(destCenter.x - srcCx, destCenter.y - srcCy) < 8 / scale ? (18 / scale + jitter) : 0);
    const transMat = jd.Mat33.translation(jd.Vec2.of(dx, dy));

    const freshCopies = [];
    const addCmds = [];
    const metaPairs = [];
    clip.elements.forEach((templateEl, idx) => {
      if (!templateEl || typeof templateEl.clone !== 'function') return;
      const cloneEl = templateEl.clone();
      if (typeof cloneEl.applyTransformation === 'function') {
        cloneEl.applyTransformation(transMat);
      }
      const shapeMeta = clip.shapes && clip.shapes[idx];
      if (shapeMeta && shapeMeta.shapeScreen && engine) {
        const movedShape = engine.cloneShape(shapeMeta.shapeScreen);
        translateShapeGeometry(movedShape, dx, dy);
        attachParametricMetadata(cloneEl, movedShape);
        metaPairs.push({ element: cloneEl, shapeMeta, movedShape });
      }
      freshCopies.push(cloneEl);
      addCmds.push(jd.EditorImage.addComponent(cloneEl, true));
    });
    if (!addCmds.length) return false;

    editor.dispatch(jd.uniteCommands(addCmds));
    clip.pasteCount = (clip.pasteCount || 0) + 1;

    metaPairs.forEach(({ element, shapeMeta, movedShape }) => {
      const reg = registerSnappedShape({
        element,
        rawStroke: null,
        shapeScreen: movedShape,
        color: shapeMeta.color,
        widthCanvas: shapeMeta.widthCanvas,
        dashLen: shapeMeta.dashLen,
        gapLen: shapeMeta.gapLen,
      });
      if (reg && Array.isArray(movedShape.anchors)) {
        state.shapeAnchorMap.set(element.getId(), movedShape.anchors);
      }
    });

    if (typeof state.tools.select?.setSelection === 'function') {
      if (state.activeTool !== 'select') selectTool('select');
      state.tools.select.setSelection(freshCopies);
      setTimeout(() => syncLassoMagicBar(), 20);
    }
    showToast(`已粘贴 ${freshCopies.length} 项（Ctrl+Z 可撤销）`, 'info', 1600);
    return true;
  }

  function duplicateSelectedElementsOffset(elems) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor || !jd || !Array.isArray(elems) || !elems.length) return false;
    const scale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const dx = 32 / scale;
    const dy = 22 / scale;
    const dupCmd = new jd.Duplicate(elems);
    const offset = jd.Mat33.translation(jd.Vec2.of(dx, dy));
    const shiftCmds = dupCmd.duplicates
      .filter((d) => typeof d.transformBy === 'function')
      .map((d) => d.transformBy(offset));
    editor.dispatch(jd.uniteCommands([dupCmd, ...shiftCmds]));

    if (engine && Array.isArray(dupCmd.duplicates)) {
      dupCmd.duplicates.forEach((dupEl, idx) => {
        const srcEl = elems[idx];
        const srcEntry = srcEl?.getId ? state.snappedShapeMap.get(srcEl.getId()) : null;
        if (srcEntry && srcEntry.shapeScreen && dupEl) {
          const movedShape = engine.cloneShape(srcEntry.shapeScreen);
          translateShapeGeometry(movedShape, dx, dy);
          registerSnappedShape({
            ...srcEntry,
            element: dupEl,
            rawStroke: null,
            shapeScreen: movedShape,
          });
        }
      });
    }
    if (typeof state.tools.select?.setSelection === 'function' && dupCmd.duplicates?.length) {
      state.tools.select.setSelection(dupCmd.duplicates);
      setTimeout(() => syncLassoMagicBar(), 20);
    } else {
      state.tools.select?.clearSelection?.();
      hideLassoMagicBar();
    }
    showToast(`已再放一份（${elems.length} 项，可直接拖动）`, 'info', 1800);
    return true;
  }

  async function saveSelectedRegionAsSolutionImage(elems) {
    if (!state.board || !state.board.publication_id) {
      showToast('自由白板未绑定题目，请使用菜单下载 PNG/SVG', 'info', 2400);
      return;
    }
    const jd = window.jsdraw;
    if (!jd || !elems.length) return;
    let union = null;
    elems.forEach((el) => {
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      union = union ? union.union(b) : b;
    });
    if (!union || union.w <= 0 || union.h <= 0) return;

    const pad = 20;
    const dpr = 2;
    const outW = Math.min(2200, Math.max(80, Math.round((union.w + pad * 2) * dpr)));
    const outH = Math.min(2200, Math.max(80, Math.round((union.h + pad * 2) * dpr)));
    const scale = Math.min(outW / (union.w + pad * 2), outH / (union.h + pad * 2));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(outW, outH));
    vp.resetTransform(
      jd.Mat33.scaling2D(scale).rightMul(jd.Mat33.translation(jd.Vec2.of(-union.x + pad, -union.y + pad))),
    );
    const renderer = new jd.CanvasRenderer(ctx, vp);
    elems.forEach((el) => {
      try { el.render(renderer, vp.visibleRect); } catch (_) {}
    });

    const dataUrl = canvas.toDataURL('image/png');
    try {
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/save-solution-image`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_data_url: dataUrl }),
      });
      showToast(data.message || '已将选区图形存为本题解析配图', 'success', 3400);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 'error', 3600);
    }
  }

  function convertSelectedStrokesToDashed(elems) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor || !jd || !engine) return;

    const strokes = elems.filter((el) => el instanceof jd.Stroke && Array.isArray(el.parts) && el.parts.length > 0);
    if (!strokes.length) {
      showToast('请选中至少一条手写笔迹', 'info', 1800);
      return;
    }

    const scale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const dashCanvas = 11 / scale;
    const gapCanvas = 7.5 / scale;
    const toAdd = [];
    const toErase = [];

    strokes.forEach((st) => {
      const styleInfo = st.getStyle ? st.getStyle() : {};
      const color = styleInfo.color || jd.Color4.fromHex('#1c242b');
      const firstPart = st.parts[0];
      const strokeWidth = firstPart?.style?.stroke?.width || (3 / scale);
      const subpaths = [];

      st.parts.forEach((part) => {
        const pts = [];
        if (part.startPoint) pts.push({ x: part.startPoint.x, y: part.startPoint.y });
        if (Array.isArray(part.commands)) {
          part.commands.forEach((cmd) => {
            if (cmd.point) pts.push({ x: cmd.point.x, y: cmd.point.y });
            else if (cmd.endPoint) pts.push({ x: cmd.endPoint.x, y: cmd.endPoint.y });
          });
        }
        if (pts.length >= 2) {
          const dashedSegs = engine.dashPolyline(pts, dashCanvas, gapCanvas);
          dashedSegs.forEach((seg) => subpaths.push({ points: seg, closed: false }));
        }
      });

      const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
        color,
        widthCanvas: strokeWidth,
        isScreenSpace: false,
      });
      if (rebuilt) {
        toErase.push(st);
        toAdd.push(rebuilt);
      }
    });

    if (!toAdd.length) return;
    const cmds = [
      new jd.Erase(toErase),
      ...toAdd.map((s) => jd.EditorImage.addComponent(s, true)),
    ];
    editor.dispatch(jd.uniteCommands(cmds));
    state.tools.select?.clearSelection?.();
    hideLassoMagicBar();
    showToast(`已将 ${toAdd.length} 笔转为虚线`, 'info', 1800);
  }

  function setupLassoMagicBar() {
    if (!els.lassoBar) return;
    els.lassoBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    els.lassoBar.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const editor = state.editor;
      const jd = window.jsdraw;
      const elems = getActiveSelectedElements();
      if (!editor || !jd || !elems.length) {
        hideLassoMagicBar();
        return;
      }

      const colorBtn = evt.target.closest('button[data-lasso-color]');
      if (colorBtn) {
        const color = hexToColor4(colorBtn.dataset.lassoColor, 1);
        const cmds = elems
          .filter((el) => typeof el.updateStyle === 'function')
          .map((el) => el.updateStyle({ color }));
        if (cmds.length) {
          editor.dispatch(jd.uniteCommands(cmds));
          showToast('已批量更换选中笔迹颜色', 'info', 1600);
        }
        return;
      }

      const actBtn = evt.target.closest('button[data-lasso-action]');
      if (!actBtn) return;
      const action = actBtn.dataset.lassoAction;

      if (action === 'scale-down' || action === 'scale-up') {
        const factor = action === 'scale-up' ? 1.18 : 0.85;
        let union = null;
        elems.forEach((el) => {
          const b = el.getBBox?.();
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
          union = union ? union.union(b) : b;
        });
        if (!union || union.w <= 0 || union.h <= 0) return;
        const nextW = union.w * factor;
        const nextH = union.h * factor;
        if (Math.min(nextW, nextH) < 32 || Math.max(nextW, nextH) > 4200) {
          showToast(action === 'scale-up' ? '已达到最大缩放尺寸' : '已达到最小缩放尺寸', 'info', 1400);
          return;
        }
        const center = jd.Vec2.of(union.x + union.w / 2, union.y + union.h / 2);
        const scaleMat = jd.Mat33.scaling2D(factor, center);
        const cmds = elems
          .map((el) => {
            if (typeof el.setZIndexAndTransformBy === 'function' && typeof el.getZIndex === 'function') {
              const z = el.getZIndex();
              return el.setZIndexAndTransformBy(scaleMat, z, z);
            }
            if (typeof el.transformBy === 'function') return el.transformBy(scaleMat);
            return null;
          })
          .filter(Boolean);
        if (cmds.length) {
          state.suppressStrokeTelemetry = elems.every((el) => isCanvasImageComponent(el));
          try {
            editor.dispatch(jd.uniteCommands(cmds));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          if (typeof state.tools.select?.setSelection === 'function') {
            state.tools.select.setSelection(elems);
          }
          setTimeout(() => syncLassoMagicBar(), 20);
        }
      } else if (action === 'copy') {
        copyElementsToCanvasClipboard(elems);
      } else if (action === 'duplicate-offset' || action === 'duplicate') {
        duplicateSelectedElementsOffset(elems);
      } else if (action === 'paste') {
        pasteCanvasClipboardAt();
      } else if (action === 'dashed') {
        convertSelectedStrokesToDashed(elems);
      } else if (action === 'save-solution-fig') {
        void saveSelectedRegionAsSolutionImage(elems);
      } else if (action === 'delete') {
        editor.dispatch(new jd.Erase(elems));
        state.tools.select?.clearSelection?.();
        hideLassoMagicBar();
        showToast(`已删除 ${elems.length} 项（Ctrl+Z 可恢复）`, 'info', 1800);
      }
    });
  }

  function fitAllContentToView({ fromShortcut = false } = {}) {
    if (
      fromShortcut &&
      (els.canvasStage?.classList.contains('is-ink-drawing') || Date.now() - (state.lastPenActivityAt || 0) < 550)
    ) {
      return;
    }
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!editor?.image || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) return;
    const elems = editor.image.getAllElements().filter((el) => el && !(typeof el.isBackground === 'function' && el.isBackground()));
    if (!elems.length) {
      editor.viewport.resetTransform(jd.Mat33.identity);
      editor.queueRerender?.();
      showToast('已回到默认画布视野', 'info', 1400);
      return;
    }
    let union = null;
    elems.forEach((el) => {
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      union = union ? union.union(b) : b;
    });
    if (!union || union.w <= 0 || union.h <= 0) return;

    const stageW = els.canvasStage?.clientWidth || 1000;
    const stageH = els.canvasStage?.clientHeight || 700;
    const padX = 48;
    const topPad = 76;
    const botPad = 36;
    const availW = Math.max(120, stageW - padX * 2);
    const availH = Math.max(120, stageH - topPad - botPad);
    const scale = Math.max(0.2, Math.min(1.8, Math.min(availW / union.w, availH / union.h)));
    const tx = Math.round((stageW - union.w * scale) / 2 - union.x * scale);
    const ty = Math.round(topPad + (availH - union.h * scale) / 2 - union.y * scale);
    applyViewportSpec({ scale, tx, ty });
    showToast('已缩放适应全部板书', 'info', 1400);
  }

  function toggleShortcutsModal(force) {
    if (!els.shortcutsModal) return;
    const willOpen = typeof force === 'boolean' ? force : els.shortcutsModal.hidden;
    els.shortcutsModal.hidden = !willOpen;
    if (willOpen) {
      closeToolPopover();
      if (els.exportMenu) els.exportMenu.hidden = true;
    }
  }

  function adjustActivePenThickness(delta) {
    if (state.activeTool && state.activeTool.startsWith('pen-')) {
      const idx = Number(state.activeTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      const step = cfg.isHighlighter ? 4 : (delta > 0 ? 0.5 : -0.5);
      const next = Math.max(1, Math.min(cfg.max || 24, Math.round((cfg.thickness + (delta > 0 ? Math.abs(step) : -Math.abs(step))) * 2) / 2));
      cfg.thickness = next;
      applyPenConfig(idx, { persist: true });
      if (state.openPopoverTool === state.activeTool) syncPopoverContents(state.activeTool);
      showToast(`当前画笔粗细：${next}px`, 'info', 1100);
    } else if (state.activeTool === 'eraser') {
      const next = Math.max(4, Math.min(60, state.eraserConfig.thickness + (delta > 0 ? 4 : -4)));
      state.eraserConfig.thickness = next;
      applyEraserConfig();
      if (state.openPopoverTool === 'eraser') syncPopoverContents('eraser');
      showToast(`橡皮擦范围：${next}px`, 'info', 1100);
    }
  }

  function toggleActivePenDashed() {
    if (!state.activeTool || !state.activeTool.startsWith('pen-')) {
      showToast('切换到画笔后再按 D 切换虚线', 'info', 1500);
      return;
    }
    const idx = Number(state.activeTool.slice(4));
    const cfg = state.penConfigs[idx];
    if (!cfg) return;
    cfg.dashed = !cfg.dashed;
    applyPenConfig(idx, { persist: true });
    if (state.openPopoverTool === state.activeTool) syncPopoverContents(state.activeTool);
    showToast(cfg.dashed ? '已切为虚线（辅助线模式）' : '已切回实线', 'info', 1500);
  }

  function clearEditorOverlayState() {
    state.shapeAnchorMap.clear();
    state.snappedShapeMap.clear();
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
    if (typeof clearCanvasImageOverlay === 'function') clearCanvasImageOverlay();
    if (typeof hideCardFigBar === 'function') hideCardFigBar();
    if (els.cardFigHandle) els.cardFigHandle.hidden = true;
    if (state.dismissedAxesPairs) state.dismissedAxesPairs.clear();
    hideSnapPill();
    hideLassoMagicBar();
  }

  function softResetEditorInstance(editor) {
    const jd = window.jsdraw;
    if (!editor || !editor.image || !jd) return false;
    try {
      clearEditorOverlayState();
      state.suppressCommandEvents = true;
      try {
        const elems = typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : [];
        const bgs = typeof editor.image.getBackgroundComponents === 'function' ? editor.image.getBackgroundComponents() : [];
        const toErase = [...elems, ...bgs].filter(Boolean);
        if (toErase.length > 0 && jd.Erase) {
          editor.dispatchNoAnnounce(new jd.Erase(toErase), false);
        } else if (toErase.length > 0 && typeof editor.image.removeElementDirectly === 'function') {
          toErase.forEach((el) => editor.image.removeElementDirectly(el));
        }
        // O(1) 清空 undo/redo 历史栈，不销毁 Editor 实例与 DOM
        if (editor.history && typeof editor.history.constructor === 'function') {
          try {
            editor.history = new editor.history.constructor(
              editor,
              editor.history.announceRedoCallback,
              editor.history.announceUndoCallback,
            );
          } catch (_) {
            /* ignore custom history ctor */
          }
        }
        if (editor.viewport && jd.Mat33?.identity && typeof editor.viewport.resetTransform === 'function') {
          editor.viewport.resetTransform(jd.Mat33.identity);
        }
        editor.clearWetInk?.();
        editor.queueRerender?.();
      } finally {
        state.suppressCommandEvents = false;
      }
      syncUndoRedoButtons();
      wbPerf.recordEditorReuse();
      wbPerf.mark('wb:editor:mounted');
      return true;
    } catch (_) {
      return false;
    }
  }

  function mountEditor({ forceRebuild = false } = {}) {
    if (!window.jsdraw || !window.jsdraw.Editor) {
      showToast('未能加载 js-draw 白板引擎，请刷新重试', 'error', 5000);
      return null;
    }
    // #95 C: 切换画板优先复用已有 Editor 实例（软重置文档与历史栈），避免销毁重建引擎与清空画布 DOM
    if (state.editor && !forceRebuild && softResetEditorInstance(state.editor)) {
      return state.editor;
    }
    if (state.editor) {
      if (typeof state.inkCleanup === 'function') {
        state.inkCleanup();
        state.inkCleanup = null;
      }
      try {
        state.editor.remove();
      } catch (_) {
        /* ignore cleanup errors */
      }
      state.editor = null;
    }
    els.canvasHost.innerHTML = '';
    clearEditorOverlayState();

    const {
      Editor,
      EditorEventType,
      PenTool,
      EraserTool,
      SelectionTool,
      TextTool,
      PanZoomTool,
      Erase,
      getLocalizationTable,
    } = window.jsdraw;
    const editor = new Editor(els.canvasHost, {
      localization: getLocalizationTable(['zh', 'zh-CN']),
      wheelEventsEnabled: true,
      minZoom: 0.15,
      maxZoom: 8,
      appInfo: {
        name: '题有据 · 内置白板',
        description: '离线数学手写白板（基于 MIT 开源引擎 js-draw）',
      },
    });
    // #95 C: 复用 Editor 的同时缓存 getAllElements() 结果：该调用会遍历整棵元素树并排序，
    // 一次落笔会在 CommandDone/存档/激光定位等多处重复调用；在增删元素或重排时失效即可。
    try {
      if (typeof window.WhiteboardPerf?.installElementListCache === 'function') {
        window.WhiteboardPerf.installElementListCache(editor.image);
      }
    } catch (_) {
      /* 旧版 perf 脚本或异常时保持原始 getAllElements 行为 */
    }
    // 使用题有据定制悬浮工具台，不再挂载 js-draw 默认工具栏与移动弹窗
    // #70 Part 2: 修复 Windows HiDPI（125%/150%/200%）下 js-draw RenderingCache 把
    // maxScale 钳死在 Math.max(1, 1.3/dpr) 导致 2 次打开白板后题卡与笔迹退化为 1× 模糊瓦片的问题，
    // 同时在干/湿墨水层和瓦片渲染器上启用高质量重采样（imageSmoothingQuality = 'high'）。
    try {
      const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
      const disp = editor.display;
      const applyHighQuality = (renderer) => {
        const c = renderer && renderer.ctx;
        if (c) {
          c.imageSmoothingEnabled = true;
          if ('imageSmoothingQuality' in c) c.imageSmoothingQuality = 'high';
        }
        return renderer;
      };
      if (disp) {
        applyHighQuality(disp.dryInkRenderer);
        applyHighQuality(disp.wetInkRenderer);
        const cacheProps = disp.cache?.sharedState?.props;
        if (cacheProps) {
          cacheProps.maxScale = Math.min(1, 1.05 / dpr);
          if (typeof cacheProps.createRenderer === 'function') {
            const origCreate = cacheProps.createRenderer;
            cacheProps.createRenderer = () => applyHighQuality(origCreate());
          }
        }
      }
    } catch (_) {
      /* graceful fallback on older/mocked display */
    }

    const basePens = editor.toolController.getMatchingTools(PenTool);
    // 扩展到 5 支 OneNote 风格独立画笔槽（墨黑 / 朱红 / 钴蓝 / 松翠 / 荧光笔）
    const extraPens = [];
    while (basePens.length + extraPens.length < state.penConfigs.length) {
      const slotIdx = basePens.length + extraPens.length;
      const newPen = new PenTool(editor, `画笔 ${slotIdx + 1}`, {
        color: hexToColor4(state.penConfigs[slotIdx].color, state.penConfigs[slotIdx].alpha),
        thickness: state.penConfigs[slotIdx].thickness,
      });
      if (typeof newPen.setToolGroup === 'function' && editor.toolController.primaryToolGroup) {
        newPen.setToolGroup(editor.toolController.primaryToolGroup);
      }
      extraPens.push(newPen);
    }
    if (extraPens.length && basePens.length && typeof editor.toolController.insertToolsAfter === 'function') {
      editor.toolController.insertToolsAfter(basePens[basePens.length - 1], extraPens);
    } else {
      extraPens.forEach((p) => editor.toolController.addPrimaryTool?.(p));
    }

    const pens = editor.toolController.getMatchingTools(PenTool);
    const eraser = editor.toolController.getMatchingTools(EraserTool)[0] || null;
    const select = editor.toolController.getMatchingTools(SelectionTool)[0] || null;
    const text = editor.toolController.getMatchingTools(TextTool)[0] || null;
    const panTools = editor.toolController.getMatchingTools(PanZoomTool);
    const primaryPan = panTools.find((t) => editor.toolController.getPrimaryTools().includes(t)) || panTools[1] || null;
    // 禁用 js-draw 内置的键盘旋转/缩放/单键切工具（会与 R 直尺 / I 插空 / L 激光笔 / 1-5 画笔冲突）
    panTools.forEach((t) => {
      if (t !== primaryPan && typeof t.setModeEnabled === 'function' && window.jsdraw.PanZoomMode) {
        t.setModeEnabled(window.jsdraw.PanZoomMode.Keyboard, false);
      }
    });
    if (window.jsdraw.ToolSwitcherShortcut) {
      editor.toolController.getMatchingTools(window.jsdraw.ToolSwitcherShortcut).forEach((t) => {
        if (typeof t.setEnabled === 'function') t.setEnabled(false);
      });
    }

    state.tools = { pens, eraser, select, text, pan: primaryPan };
    for (let i = 0; i < Math.min(state.penConfigs.length, pens.length); i += 1) {
      enhancePenTool(pens[i], i);
      applyPenConfig(i);
    }
    applyEraserConfig();
    applySelectConfig();
    applyTextConfig();

    editor.notifier.on(EditorEventType.ViewportChanged, () => {
      repositionSpatialPins();
      repositionVisualCues();
      if (state.lassoBarVisible) syncLassoMagicBar();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden) {
        showSnapPill(state.lastSnappedEntry);
      }
      if (state.axesPrompt?.visible) {
        positionAxesPrompt();
      }
      if (state.armedShapeMoveEntry || (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden)) {
        ensureLaserLoop();
      }
    });

    editor.notifier.on(EditorEventType.UndoRedoStackUpdated, (evt) => {
      syncUndoRedoButtons();
      archiveRuntime.nextCommandIsRedo = Boolean(evt && Number(evt.stackUpdateType) === 2);
    });

    editor.notifier.on(EditorEventType.CommandDone, (evt) => {
      syncUndoRedoButtons();
      if (typeof syncQuestionCardReference === 'function') syncQuestionCardReference();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      const nowMs = Date.now();
      state.lastUserActivityAt = nowMs;
      state.unansweredGreetingCount = 0;
      const cmd = evt && evt.command;
      const isErase = Boolean(Erase && cmd instanceof Erase);
      const wasRedo = Boolean(archiveRuntime.nextCommandIsRedo);
      archiveRuntime.nextCommandIsRedo = false;
      archiveRecordBoardChange(wasRedo ? 'redo' : 'done', wasRedo ? {} : { erase_command: isErase });
      if (!state.suppressStrokeTelemetry) {
        syncStrokeTimeline({ now: nowMs });
        scheduleHistoryFrameCapture({ force: isErase });
        if (state.monitor) {
          if (isErase) {
            state.monitor.recordErase();
          } else {
            const slotHit = detectLatestStrokeAnswerSlot();
            state.monitor.recordStroke(
              nowMs,
              slotHit ? { answerZone: slotHit.zone, answerTarget: slotHit.target } : undefined,
            );
          }
        }
      }
      // Barge-In 打断：仅后台静默自动巡检的慢脑推演期间，学生又连续落了 4 笔以上才静默取消过期巡检；
      // 用户主动提问或点击按钮后即使继续写字也不中途“放鸽子”，且绝不删除已说出的气泡
      if (
        !state.suppressStrokeTelemetry &&
        !isErase &&
        state.companionBusy &&
        state.companionBusyBrain === 'deep' &&
        state.companionBusyIsAuto &&
        state.monitor
      ) {
        const tel = typeof state.monitor.telemetry === 'function'
          ? state.monitor.telemetry(nowMs)
          : state.monitor.getTelemetry?.(nowMs);
        const curStrokes = Number(tel?.stroke_count || 0);
        if (curStrokes - state.deepStartedStrokeCount >= 4) {
          abortPendingDeepThink({ removeStallTip: false });
        }
      }
      updateRhythmUI();
      scheduleAutoSave();
      if (state.activeTool === 'select') setTimeout(() => syncLassoMagicBar(), 30);
    });

    editor.notifier.on(EditorEventType.CommandUndone, () => {
      syncUndoRedoButtons();
      cancelShapeDrag();
      clearArmedShapeMove();
      hideAxesPrompt();
      hideSnapPill();
      if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
      if (typeof syncQuestionCardReference === 'function') syncQuestionCardReference();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      syncStrokeTimeline({ now: Date.now() });
      scheduleHistoryFrameCapture({ force: true });
      if (state.monitor) state.monitor.recordUndo();
      archiveRecordBoardChange('undo');
      updateRhythmUI();
      scheduleAutoSave();
      if (state.activeTool === 'select') setTimeout(() => syncLassoMagicBar(), 30);
    });

    state.editor = editor;
    selectTool(state.activeTool || 'pen-0');
    applyPalmRejection(state.palmReject);
    attachCoalescedPenPipeline(editor);
    attachWebViewInkBoost(editor);
    syncUndoRedoButtons();
    resizeLaserCanvas();
    wbPerf.recordEditorMount();
    wbPerf.mark('wb:editor:mounted');
    return editor;
  }

  function downscaleDataUrl(dataUrl, maxEdge = 720) {
    if (!dataUrl) return Promise.resolve('');
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w = Math.max(1, img.naturalWidth || img.width);
          const h = Math.max(1, img.naturalHeight || img.height);
          const longest = Math.max(w, h);
          const ratio = longest > maxEdge ? maxEdge / longest : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * ratio));
          canvas.height = Math.max(1, Math.round(h * ratio));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/png'));
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function computeTightSnapshotCrop(
    contentRects,
    screenW,
    screenH,
    { pad = 36, minW = 320, minH = 200, maxAreaRatio = 0.78 } = {},
  ) {
    const sw = Math.max(1, Number(screenW) || 1);
    const sh = Math.max(1, Number(screenH) || 1);
    const full = { x: 0, y: 0, w: sw, h: sh, cropped: false };
    if (!Array.isArray(contentRects) || contentRects.length === 0) return full;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = false;
    contentRects.forEach((r) => {
      if (!r) return;
      const rx = Number(r.x);
      const ry = Number(r.y);
      const rw = Number(r.w);
      const rh = Number(r.h);
      if (![rx, ry, rw, rh].every(Number.isFinite) || rw <= 0 || rh <= 0) return;
      const ix1 = Math.max(0, rx);
      const iy1 = Math.max(0, ry);
      const ix2 = Math.min(sw, rx + rw);
      const iy2 = Math.min(sh, ry + rh);
      if (ix2 <= ix1 || iy2 <= iy1) return;
      minX = Math.min(minX, ix1);
      minY = Math.min(minY, iy1);
      maxX = Math.max(maxX, ix2);
      maxY = Math.max(maxY, iy2);
      found = true;
    });
    if (!found) return full;

    let x1 = Math.max(0, minX - pad);
    let y1 = Math.max(0, minY - pad);
    let x2 = Math.min(sw, maxX + pad);
    let y2 = Math.min(sh, maxY + pad);

    const effMinW = Math.min(sw, Math.max(1, minW));
    const effMinH = Math.min(sh, Math.max(1, minH));
    if (x2 - x1 < effMinW) {
      const cx = (x1 + x2) / 2;
      x1 = cx - effMinW / 2;
      x2 = cx + effMinW / 2;
      if (x1 < 0) { x2 = Math.min(sw, x2 - x1); x1 = 0; }
      if (x2 > sw) { x1 = Math.max(0, x1 - (x2 - sw)); x2 = sw; }
    }
    if (y2 - y1 < effMinH) {
      const cy = (y1 + y2) / 2;
      y1 = cy - effMinH / 2;
      y2 = cy + effMinH / 2;
      if (y1 < 0) { y2 = Math.min(sh, y2 - y1); y1 = 0; }
      if (y2 > sh) { y1 = Math.max(0, y1 - (y2 - sh)); y2 = sh; }
    }

    const x = Math.max(0, Math.floor(x1));
    const y = Math.max(0, Math.floor(y1));
    const w = Math.max(1, Math.min(sw - x, Math.ceil(x2) - x));
    const h = Math.max(1, Math.min(sh - y, Math.ceil(y2) - y));
    if ((w * h) >= (sw * sh * maxAreaRatio)) return full;
    return { x, y, w, h, cropped: true };
  }

  function formatQuestionCardLabel({ figureWidth = 0, cardWidth = 0, layoutMode = 'row' } = {}) {
    const fw = Math.max(0, Math.round(Number(figureWidth) || 0));
    const cw = Math.max(0, Math.round(Number(cardWidth) || 0));
    const ly = layoutMode === 'column' ? 'column' : 'row';
    return `${CARD_LABEL_PREFIX}|fw=${fw}|cw=${cw}|ly=${ly}`;
  }

  function parseQuestionCardLabel(rawLabel) {
    const text = String(rawLabel || '').trim();
    if (!text.startsWith(CARD_LABEL_PREFIX)) {
      return { isCard: false, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    }
    const meta = { isCard: true, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    text.split('|').slice(1).forEach((part) => {
      const idx = part.indexOf('=');
      if (idx <= 0) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 'fw') {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) meta.figureWidth = n;
      } else if (k === 'cw') {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) meta.cardWidth = n;
      } else if (k === 'ly' && (v === 'row' || v === 'column')) {
        meta.layoutMode = v;
      }
    });
    return meta;
  }

  const CARD_FIGURE_LABEL_PREFIX = 'tiyouju-question-figure';
  const FIGURE_ANCHOR_SNAP_PX = 24;

  function formatQuestionFigureLabel({ figId = '', slot = 'stem', figIndex = 0, widthMm = 0, ax = 0, ay = 0 } = {}) {
    const cleanId = String(figId || '').replace(/\|/g, '_');
    const cleanSlot = window.QBCard ? window.QBCard.normalizeSlot(slot) : (String(slot || 'stem') || 'stem');
    const idx = Number.isInteger(Number(figIndex)) ? Number(figIndex) : 0;
    const wmm = Math.round(Math.max(0, Number(widthMm) || 0) * 10) / 10;
    const rx = Math.round((Number(ax) || 0) * 10000) / 10000;
    const ry = Math.round((Number(ay) || 0) * 10000) / 10000;
    return `${CARD_FIGURE_LABEL_PREFIX}|id=${cleanId}|slot=${cleanSlot}|idx=${idx}|wmm=${wmm}|ax=${rx}|ay=${ry}`;
  }

  function parseQuestionFigureLabel(rawLabel) {
    const text = String(rawLabel || '').trim();
    if (!text.startsWith(CARD_FIGURE_LABEL_PREFIX)) {
      return { isFigure: false, figId: '', slot: 'stem', figIndex: -1, widthMm: null, ax: null, ay: null };
    }
    const meta = { isFigure: true, figId: '', slot: 'stem', figIndex: -1, widthMm: null, ax: null, ay: null };
    text.split('|').slice(1).forEach((part) => {
      const idx = part.indexOf('=');
      if (idx <= 0) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 'id') meta.figId = v;
      else if (k === 'slot') meta.slot = v || 'stem';
      else if (k === 'idx' && Number.isFinite(Number(v))) meta.figIndex = Math.trunc(Number(v));
      else if (k === 'wmm' && Number.isFinite(Number(v)) && Number(v) > 0) meta.widthMm = Math.round(Number(v) * 10) / 10;
      else if (k === 'ax' && Number.isFinite(Number(v))) meta.ax = Number(v);
      else if (k === 'ay' && Number.isFinite(Number(v))) meta.ay = Number(v);
    });
    return meta;
  }

  function computeFigureAnchorSnap(droppedCanvasPt, anchorCanvasPt, vpScale = 1, snapThresholdPx = FIGURE_ANCHOR_SNAP_PX) {
    if (!droppedCanvasPt || !anchorCanvasPt) return { snapped: false, x: droppedCanvasPt?.x || 0, y: droppedCanvasPt?.y || 0 };
    const scale = Math.max(0.05, Number(vpScale) || 1);
    const distScreen = Math.hypot(droppedCanvasPt.x - anchorCanvasPt.x, droppedCanvasPt.y - anchorCanvasPt.y) * scale;
    if (distScreen <= snapThresholdPx) {
      return { snapped: true, x: anchorCanvasPt.x, y: anchorCanvasPt.y, distScreen };
    }
    return { snapped: false, x: droppedCanvasPt.x, y: droppedCanvasPt.y, distScreen };
  }

  function resolveQuestionFigureAnchorCanvasPos(figMeta) {
    if (!figMeta?.isFigure) return null;
    const cardEl = findLiveQuestionCardElement();
    const cardBox = cardEl ? safeElementBBox(cardEl) : null;
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    const matched = regions.find((r) => r && r.kind === 'figure' && figMeta.figId && r.figId === figMeta.figId);
    const rx = matched ? matched.rx : figMeta.ax;
    const ry = matched ? matched.ry : figMeta.ay;
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
    return { x: cardBox.x + rx * cardBox.w, y: cardBox.y + ry * cardBox.h };
  }

  function persistQuestionFigureWidthMm(el, figMeta, rawWidthMm) {
    if (!figMeta?.isFigure) return null;
    const clampedMm = window.QBCard ? window.QBCard.clampWidthMm(rawWidthMm) : Math.round(Math.max(5, Math.min(178, Number(rawWidthMm) || 40)) * 10) / 10;
    if (!clampedMm) return null;
    const updatedLabel = formatQuestionFigureLabel({ ...figMeta, widthMm: clampedMm });
    try {
      if (el?.image?.image && typeof el.image.image.setAttribute === 'function') {
        el.image.image.setAttribute('alt', updatedLabel);
        el.image.image.setAttribute('aria-label', updatedLabel);
      }
      if (typeof el?.setAltText === 'function') el.setAltText(updatedLabel);
    } catch (_) {
      /* ignore js-draw internal label setter differences */
    }
    const q = state.board && state.board.question;
    const figs = q?.content && Array.isArray(q.content.figures) ? q.content.figures : null;
    if (figs && figMeta.figIndex >= 0 && figMeta.figIndex < figs.length && figs[figMeta.figIndex] && typeof figs[figMeta.figIndex] === 'object') {
      figs[figMeta.figIndex].width_mm = clampedMm;
      const pubId = q.publication_id || q.id;
      const sourceQid = q.question_id;
      const patchBody = JSON.stringify({ figures: [{ index: figMeta.figIndex, width_mm: clampedMm }], by: 'human' });
      const headers = { 'Content-Type': 'application/json', 'X-QB-Request': '1' };
      if (pubId) {
        fetch(`/api/library/${encodeURIComponent(pubId)}/figure-display`, { method: 'POST', headers, body: patchBody }).catch(() => {});
      } else if (sourceQid) {
        fetch(`/api/questions/${encodeURIComponent(sourceQid)}/figure-display`, { method: 'POST', headers, body: patchBody }).catch(() => {});
      }
    }
    if (typeof scheduleAutoSave === 'function') scheduleAutoSave();
    return clampedMm;
  }

  function isCanvasImageComponent(el) {
    if (!el) return false;
    const ImageComp = window.jsdraw && window.jsdraw.ImageComponent;
    return Boolean(ImageComp && el instanceof ImageComp);
  }

  function isActualQuestionCardElement(el) {
    if (!el) return false;
    if (state.questionCardElement && el === state.questionCardElement) return true;
    if (!isCanvasImageComponent(el)) return false;
    const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
    if (alt.startsWith(CARD_LABEL_PREFIX)) return true;
    if (alt) return false;
    if (!state.board || !state.board.question) return false;
    const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
    return Boolean(b && b.w >= 260 && b.h >= 60);
  }

  function findLiveQuestionCardElement(elementsOverride = null) {
    const elements = Array.isArray(elementsOverride)
      ? elementsOverride
      : (state.editor && state.editor.image && typeof state.editor.image.getAllElements === 'function'
          ? state.editor.image.getAllElements()
          : []);
    if (!elements.length) return null;
    if (state.questionCardElement && elements.includes(state.questionCardElement)) {
      return state.questionCardElement;
    }
    const tagged = elements.find((el) => {
      if (!isCanvasImageComponent(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      return alt.startsWith(CARD_LABEL_PREFIX);
    });
    if (tagged) {
      state.questionCardElement = tagged;
      return tagged;
    }
    if (!state.board || !state.board.question) return null;
    const legacy = elements.find((el) => {
      if (!isCanvasImageComponent(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      if (alt) return false;
      const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
      return Boolean(b && b.w >= 260 && b.h >= 60);
    }) || null;
    if (legacy) state.questionCardElement = legacy;
    return legacy;
  }

  function isQuestionCardComponent(el) {
    if (!el) return false;
    if (state.questionCardElement && el === state.questionCardElement) return true;
    return isCanvasImageComponent(el);
  }

  function elementToScreenRect(el, vp) {
    if (!el || typeof el.getBBox !== 'function' || !vp || typeof vp.canvasToScreen !== 'function') {
      return null;
    }
    if (!window.jsdraw || !window.jsdraw.Vec2) return null;
    const b = el.getBBox();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w < 0 || b.h < 0) return null;
    const w = Math.max(0.5, b.w);
    const h = Math.max(0.5, b.h);
    const Vec2 = window.jsdraw.Vec2;
    const corners = [
      vp.canvasToScreen(Vec2.of(b.x, b.y)),
      vp.canvasToScreen(Vec2.of(b.x + w, b.y)),
      vp.canvasToScreen(Vec2.of(b.x, b.y + h)),
      vp.canvasToScreen(Vec2.of(b.x + w, b.y + h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (corners.length === 0) return null;
    const minX = Math.min(...corners.map((p) => p.x));
    const minY = Math.min(...corners.map((p) => p.y));
    const maxX = Math.max(...corners.map((p) => p.x));
    const maxY = Math.max(...corners.map((p) => p.y));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY), canvasBBox: b };
  }

  function collectCanvasScreenRects(vp) {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const rects = [];
    state.editor.image.getAllElements().forEach((el) => {
      const r = elementToScreenRect(el, vp);
      if (r && r.canvasBBox && r.canvasBBox.w > 0 && r.canvasBBox.h > 0) {
        rects.push({ x: r.x, y: r.y, w: r.w, h: r.h });
      }
    });
    return rects;
  }

  function collectActiveStrokeElements() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const elements = state.editor.image.getAllElements();
    return elements.filter((el) => el && el !== state.questionCardElement && !isQuestionCardComponent(el));
  }

  function safeElementBBox(el) {
    if (!el || typeof el.getBBox !== 'function') return null;
    const b = el.getBBox();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.w) || !Number.isFinite(b.h)) {
      return null;
    }
    return { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
  }

  function syncStrokeTimeline({ now = Date.now(), isHydrate = false, savedTimeline = null } = {}) {
    const activeEls = collectActiveStrokeElements();
    if (isHydrate) {
      state.strokeMetaMap.clear();
      state.recentEraseTrail = [];
      state.strokeSeq = 0;
      const saved = Array.isArray(savedTimeline) ? savedTimeline : [];
      const usedSaved = new Set();
      let maxSeq = 0;
      activeEls.forEach((el, idx) => {
        const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
        let matched = null;
        if (saved[idx] && !usedSaved.has(idx)) {
          const cand = saved[idx];
          if (Math.hypot((cand.x || 0) - bbox.x, (cand.y || 0) - bbox.y) <= 18) {
            matched = { idx, item: cand };
          }
        }
        if (!matched) {
          let bestDist = 20;
          for (let j = 0; j < saved.length; j += 1) {
            if (usedSaved.has(j)) continue;
            const cand = saved[j];
            if (!cand) continue;
            const d = Math.hypot((cand.x || 0) - bbox.x, (cand.y || 0) - bbox.y);
            if (d < bestDist) {
              bestDist = d;
              matched = { idx: j, item: cand };
            }
          }
        }
        if (matched) {
          usedSaved.add(matched.idx);
          const seq = Math.max(1, Number(matched.item.seq) || (idx + 1));
          const createdAt = Number(matched.item.created_at) || 0;
          maxSeq = Math.max(maxSeq, seq);
          state.strokeMetaMap.set(el, {
            seq,
            createdAt,
            timestampKnown: createdAt > 0,
            bbox,
          });
        } else {
          const seq = maxSeq + 1;
          maxSeq = seq;
          state.strokeMetaMap.set(el, {
            seq,
            createdAt: 0,
            timestampKnown: false,
            bbox,
          });
        }
      });
      state.strokeSeq = maxSeq;
      return;
    }

    const activeSet = new Set(activeEls);
    for (const [el, meta] of Array.from(state.strokeMetaMap.entries())) {
      if (!activeSet.has(el)) {
        if (meta && meta.bbox) {
          const erasedPaths = Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
            ? meta.pathStrings
            : extractElementPathStrings(el);
          state.recentEraseTrail.push({
            at: now,
            x: meta.bbox.x,
            y: meta.bbox.y,
            w: meta.bbox.w,
            h: meta.bbox.h,
            pathStrings: erasedPaths.slice(0, 6),
          });
          if (state.recentEraseTrail.length > 16) {
            state.recentEraseTrail = state.recentEraseTrail.slice(-16);
          }
        }
        state.strokeMetaMap.delete(el);
      }
    }

    const recentKin =
      state.lastStrokeKinematics && now - state.lastStrokeKinematics.endedAt <= 2500
        ? state.lastStrokeKinematics
        : null;
    // 普通落笔只新增笔迹，旧元素几何不变；只为新元素测量，同长度变化（移动/缩放/撤销重做）仍全量刷新。
    const addedElements = activeEls.length > state.strokeMetaMap.size;
    activeEls.forEach((el) => {
      const existing = state.strokeMetaMap.get(el);
      if (!existing) {
        const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
        state.strokeSeq += 1;
        state.strokeMetaMap.set(el, {
          seq: state.strokeSeq,
          createdAt: now,
          timestampKnown: true,
          bbox,
          pathStrings: extractElementPathStrings(el),
          hesitant: Boolean(recentKin && recentKin.hesitant),
          durationMs: recentKin ? recentKin.durationMs : 0,
        });
        return;
      }
      if (addedElements) return;
      const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
      existing.bbox = bbox;
      if (!Array.isArray(existing.pathStrings) || existing.pathStrings.length === 0) {
        existing.pathStrings = extractElementPathStrings(el);
      }
    });
  }

  function serializeStrokeTimeline() {
    syncStrokeTimeline({ now: Date.now() });
    const activeEls = collectActiveStrokeElements();
    const out = [];
    activeEls.forEach((el) => {
      const meta = state.strokeMetaMap.get(el);
      const bbox = safeElementBBox(el);
      if (!meta || !bbox) return;
      out.push({
        seq: meta.seq,
        created_at: meta.timestampKnown ? Math.round(meta.createdAt) : 0,
        x: Math.round(bbox.x),
        y: Math.round(bbox.y),
        w: Math.round(bbox.w),
        h: Math.round(bbox.h),
      });
    });
    return out.slice(-150);
  }

  function resolveQuestionCardBox() {
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl) return null;
    const b = safeElementBBox(cardEl);
    return b && b.w > 0 && b.h > 0 ? b : null;
  }

  function computeCanvasSpatiotemporalState(now = Date.now()) {
    syncStrokeTimeline({ now });
    const cardBox = resolveQuestionCardBox();
    const activeEls = collectActiveStrokeElements();
    const records = [];
    activeEls.forEach((el, idx) => {
      const bbox = safeElementBBox(el);
      if (!bbox) return;
      const meta = state.strokeMetaMap.get(el);
      records.push({
        el,
        seq: meta ? meta.seq : (idx + 1),
        createdAt: meta ? meta.createdAt : 0,
        timestampKnown: Boolean(meta && meta.timestampKnown),
        hesitant: Boolean(meta && meta.hesitant),
        x: bbox.x,
        y: bbox.y,
        w: bbox.w,
        h: bbox.h,
      });
    });
    const builder = window.WhiteboardCompanion && window.WhiteboardCompanion.buildStrokeSpatiotemporalGroups;
    if (typeof builder !== 'function') {
      return { groups: [], latestGroup: null, recentErases: [], timelineSummary: '', cardBox };
    }
    const built = builder(records, cardBox, state.questionCardRegions, {
      now,
      recentErases: state.recentEraseTrail,
      maxGroups: 8,
    });
    return { ...built, cardBox };
  }

  function canvasBBoxToScreenRect(bbox, vp) {
    if (!bbox || !vp || typeof vp.canvasToScreen !== 'function' || !window.jsdraw || !window.jsdraw.Vec2) {
      return null;
    }
    const Vec2 = window.jsdraw.Vec2;
    const w = Math.max(1, bbox.w);
    const h = Math.max(1, bbox.h);
    const corners = [
      vp.canvasToScreen(Vec2.of(bbox.x, bbox.y)),
      vp.canvasToScreen(Vec2.of(bbox.x + w, bbox.y)),
      vp.canvasToScreen(Vec2.of(bbox.x, bbox.y + h)),
      vp.canvasToScreen(Vec2.of(bbox.x + w, bbox.y + h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (corners.length === 0) return null;
    const minX = Math.min(...corners.map((p) => p.x));
    const minY = Math.min(...corners.map((p) => p.y));
    const maxX = Math.max(...corners.map((p) => p.x));
    const maxY = Math.max(...corners.map((p) => p.y));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function extractElementPathStrings(el) {
    if (!el || typeof el.getParts !== 'function') return [];
    const out = [];
    try {
      const parts = el.getParts();
      if (!Array.isArray(parts)) return [];
      parts.forEach((part) => {
        const p = part && part.path;
        if (!p) return;
        const d =
          typeof p.toString === 'function'
            ? p.toString()
            : (typeof p.serialize === 'function' ? p.serialize() : '');
        if (d && d.length > 2) out.push(d);
      });
    } catch (_) {
      return [];
    }
    return out;
  }

  function applyWorldToOutputTransform(ctx, outW, outH, crop, vp) {
    if (!ctx || !crop || crop.w <= 0 || crop.h <= 0 || !vp || typeof vp.canvasToScreen !== 'function') {
      return false;
    }
    if (!window.jsdraw || !window.jsdraw.Vec2) return false;
    const Vec2 = window.jsdraw.Vec2;
    const p0 = vp.canvasToScreen(Vec2.of(0, 0));
    const px = vp.canvasToScreen(Vec2.of(1, 0));
    const py = vp.canvasToScreen(Vec2.of(0, 1));
    if (!p0 || !px || !py || ![p0.x, p0.y, px.x, px.y, py.x, py.y].every(Number.isFinite)) {
      return false;
    }
    const sxScale = outW / crop.w;
    const syScale = outH / crop.h;
    ctx.setTransform(
      (px.x - p0.x) * sxScale,
      (px.y - p0.y) * syScale,
      (py.x - p0.x) * sxScale,
      (py.y - p0.y) * syScale,
      (p0.x - crop.x) * sxScale,
      (p0.y - crop.y) * syScale,
    );
    return true;
  }

  function drawFlowArrow(ctx, fromBox, toBox, isLatestHop) {
    const fx = fromBox.x + fromBox.w / 2;
    const fy = fromBox.y + fromBox.h / 2;
    const tx = toBox.x + toBox.w / 2;
    const ty = toBox.y + toBox.h / 2;
    const dx = tx - fx;
    const dy = ty - fy;
    const dist = Math.hypot(dx, dy);
    if (dist < 40) return false;
    const ux = dx / dist;
    const uy = dy / dist;

    // 起点与终点停在各自框边缘之外，绝不穿透框内文字
    const startOff = Math.min(dist * 0.35, Math.hypot((fromBox.w / 2) * ux, (fromBox.h / 2) * uy) + 8);
    const endOff = Math.min(dist * 0.35, Math.hypot((toBox.w / 2) * ux, (toBox.h / 2) * uy) + 10);
    if (startOff + endOff >= dist - 14) return false;

    const sx = fx + ux * startOff;
    const sy = fy + uy * startOff;
    const ex = tx - ux * endOff;
    const ey = ty - uy * endOff;
    const curve = Math.min(28, dist * 0.14);
    const mx = (sx + ex) / 2 - uy * curve;
    const my = (sy + ey) / 2 + ux * curve;

    ctx.save();
    ctx.strokeStyle = isLatestHop ? 'rgba(234, 88, 12, 0.52)' : 'rgba(100, 116, 139, 0.42)';
    ctx.fillStyle = isLatestHop ? 'rgba(234, 88, 12, 0.62)' : 'rgba(100, 116, 139, 0.50)';
    ctx.lineWidth = isLatestHop ? 2 : 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.stroke();

    const angle = Math.atan2(ey - my, ex - mx);
    const headLen = 7;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - headLen * Math.cos(angle - Math.PI / 6), ey - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(ex - headLen * Math.cos(angle + Math.PI / 6), ey - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return true;
  }

  /**
   * 离屏二维时空感官引擎（绝不改动学生真实画布）：
   *   1. 离屏分色通道：印刷题面淡化灰黑 / 较早手写藏青 / 最新手写朱砂橙
   *   2. 犹豫热力光晕：反复擦改或写得犹豫处底衬淡琥珀光晕
   *   3. 幽灵墨迹：刚擦掉的矢量笔迹绘成淡玫瑰红虚线残影 + 已擦时间标
   *   4. 思考轨迹连线：淡虚线弯箭头串联 ① ⇢ ② ⇢ ③ ⇢ ④
   *   5. 时空编号框：外置非遮挡标签清晰区分先后与最新
   */
  function drawPerceptualLayersOnCanvas(
    ctx,
    outW,
    outH,
    crop,
    vp,
    { groups = [], ghostErases = [], colorChannels = true, boxesAndFlow = true } = {},
  ) {
    const flags = {
      hasTemporalOverlay: false,
      hasColorChannels: false,
      hasGhostInk: false,
      hasFlowArrows: false,
      hasHesitationHalo: false,
      hasCoordRuler: false,
      adaptiveDenseMode: false,
    };
    if (!ctx || !crop || crop.w <= 0 || crop.h <= 0 || !vp) return flags;

    const list = Array.isArray(groups) ? groups : [];
    const ghosts = Array.isArray(ghostErases) ? ghostErases : [];
    const densityPlan =
      typeof window.WhiteboardCompanion?.planPerceptualOverlayDensity === 'function'
        ? window.WhiteboardCompanion.planPerceptualOverlayDensity(list)
        : {
            denseMode: list.length >= 5,
            flowStartIndex: list.length >= 5 ? Math.max(0, list.length - 3) : 0,
            items: list.map((g, idx) => ({
              index: idx,
              isLatest: Boolean(g && g.is_latest),
              isRecentFocus: list.length < 5 || idx >= Math.max(0, list.length - 3),
              showBox: list.length < 5 || idx >= Math.max(0, list.length - 3),
              compactBadge: list.length >= 5 && idx < Math.max(0, list.length - 3),
              inkColor: g && g.is_latest ? '#ea580c' : '#1d4ed8',
              badgeText: String(g?.badge_text || g?.marker || ''),
            })),
          };
    flags.adaptiveDenseMode = Boolean(densityPlan.denseMode);

    // 预投影各组在输出画布中的像素矩形
    const projectedGroups = list
      .map((g, idx) => {
        const sr = canvasBBoxToScreenRect(g.bbox, vp);
        if (!sr) return null;
        const ox = ((sr.x - crop.x) / crop.w) * outW;
        const oy = ((sr.y - crop.y) / crop.h) * outH;
        const ow = (sr.w / crop.w) * outW;
        const oh = (sr.h / crop.h) * outH;
        if (ox + ow < 0 || oy + oh < 0 || ox > outW || oy > outH) return null;
        const pad = g.is_latest ? 7 : 5;
        const fx = Math.max(2, Math.floor(ox - pad));
        const fy = Math.max(2, Math.floor(oy - pad));
        const fx2 = Math.min(outW - 2, Math.ceil(ox + ow + pad));
        const fy2 = Math.min(outH - 2, Math.ceil(oy + oh + pad));
        const planItem = densityPlan.items[idx] || {
          showBox: true,
          compactBadge: false,
          inkColor: g.is_latest ? '#ea580c' : '#1d4ed8',
          badgeText: String(g.badge_text || g.marker || ''),
        };
        return { g, idx, planItem, box: { x: fx, y: fy, w: Math.max(8, fx2 - fx), h: Math.max(8, fy2 - fy) } };
      })
      .filter(Boolean);

    // 1. 离屏分色通道 + 犹豫热力底衬 + 幽灵墨迹（矢量级精确渲染）
    const canPath2D = typeof Path2D === 'function';
    if (canPath2D && (colorChannels || ghosts.length > 0)) {
      const coloredBatches = [];
      if (colorChannels) {
        list.forEach((g, idx) => {
          const elsInGroup = Array.isArray(g.elements) ? g.elements : [];
          const paths = [];
          elsInGroup.forEach((el) => {
            const meta = state.strokeMetaMap.get(el);
            const pList =
              meta && Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
                ? meta.pathStrings
                : extractElementPathStrings(el);
            if (pList.length > 0) paths.push(...pList);
          });
          if (paths.length > 0) {
            const planItem = densityPlan.items[idx];
            coloredBatches.push({
              isLatest: Boolean(g.is_latest),
              inkColor: planItem?.inkColor || (g.is_latest ? '#ea580c' : '#1d4ed8'),
              paths,
            });
          }
        });
      }

      if (coloredBatches.length > 0) {
        // 柔和降淡印刷题面对比度，让彩色手写笔迹瞬间与印刷横线/符号/原图剥离
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(0, 0, outW, outH);
        ctx.restore();
      }

      // 1b. 犹豫/反复涂改热力光晕（画在笔迹底层，零遮挡）
      if (boxesAndFlow) {
        projectedGroups.forEach(({ g, box }) => {
          if (!g.hesitant) return;
          ctx.save();
          ctx.fillStyle = 'rgba(251, 191, 36, 0.16)';
          drawRoundedRectPath(ctx, Math.max(0, box.x - 4), Math.max(0, box.y - 4), box.w + 8, box.h + 8, 10);
          ctx.fill();
          ctx.restore();
          flags.hasHesitationHalo = true;
        });
      }

      // 1c. 幽灵墨迹（最近刚擦掉的矢量笔迹，淡玫瑰红残影）
      if (boxesAndFlow && ghosts.length > 0) {
        ctx.save();
        if (applyWorldToOutputTransform(ctx, outW, outH, crop, vp)) {
          ghosts.forEach((gh) => {
            const pList = Array.isArray(gh.pathStrings) ? gh.pathStrings : [];
            pList.forEach((d) => {
              try {
                const p2d = new Path2D(d);
                ctx.fillStyle = 'rgba(225, 29, 72, 0.24)';
                ctx.fill(p2d);
                ctx.strokeStyle = 'rgba(225, 29, 72, 0.44)';
                ctx.lineWidth = 0.8;
                ctx.setLineDash([4, 3]);
                ctx.stroke(p2d);
                flags.hasGhostInk = true;
              } catch (_) {}
            });
          });
        }
        ctx.restore();
      }

      // 1d. 重绘分色手写笔迹：较早藏青(密草稿时更柔和浅蓝) / 最新朱砂橙 #ea580c
      if (coloredBatches.length > 0) {
        ctx.save();
        if (applyWorldToOutputTransform(ctx, outW, outH, crop, vp)) {
          coloredBatches.forEach((batch) => {
            const inkColor = batch.inkColor || (batch.isLatest ? '#ea580c' : '#1d4ed8');
            ctx.fillStyle = inkColor;
            ctx.strokeStyle = inkColor;
            ctx.lineWidth = batch.isLatest ? 0.65 : 0.45;
            batch.paths.forEach((d) => {
              try {
                const p2d = new Path2D(d);
                ctx.fill(p2d);
                ctx.stroke(p2d);
                flags.hasColorChannels = true;
              } catch (_) {}
            });
          });
        }
        ctx.restore();
      }
    }

    if (!boxesAndFlow) return flags;

    // 1e. 内边缘极淡 0~1000 归一化刻度尺（不增加画幅偏移，零坐标畸变校准视觉模型定位）
    if (outW >= 320 && outH >= 180) {
      ctx.save();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
      ctx.fillStyle = 'rgba(71, 85, 105, 0.48)';
      ctx.font = '600 9px "Consolas", "Segoe UI", monospace';
      ctx.lineWidth = 1;
      [200, 400, 600, 800].forEach((tick) => {
        const tx = Math.round((tick / 1000) * outW);
        ctx.beginPath();
        ctx.moveTo(tx + 0.5, 0);
        ctx.lineTo(tx + 0.5, 5);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(tick), tx, 5);

        const ty = Math.round((tick / 1000) * outH);
        ctx.beginPath();
        ctx.moveTo(0, ty + 0.5);
        ctx.lineTo(5, ty + 0.5);
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(tick), 6, ty);
      });
      ctx.restore();
      flags.hasCoordRuler = true;
    }

    // 2. 思考轨迹弯箭头 ① ⇢ ② ⇢ ③ ⇢ ④（密草稿时仅连结最近关键步，保持高信噪比）
    const arrowStart = Math.max(0, Number(densityPlan.flowStartIndex || 0));
    for (let i = 0; i < projectedGroups.length - 1; i += 1) {
      if (projectedGroups[i].idx < arrowStart) continue;
      const drawn = drawFlowArrow(
        ctx,
        projectedGroups[i].box,
        projectedGroups[i + 1].box,
        i === projectedGroups.length - 2,
      );
      if (drawn) flags.hasFlowArrows = true;
    }

    const fontSize = Math.max(11, Math.min(14, Math.round(outW / 80)));
    const pillH = fontSize + 8;
    const placedBadges = [];
    const placeBadge = (fx, fy, fw, fh, label, bgColor) => {
      ctx.save();
      ctx.setLineDash([]);
      ctx.font = `700 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      const textW = Math.ceil(ctx.measureText(label).width);
      const pw = Math.min(outW - 4, textW + 12);
      let px = Math.max(2, Math.min(outW - pw - 2, fx));
      let py = fy - pillH - 3;
      if (py < 2) py = fy + fh + 3;
      if (py + pillH > outH - 2) py = Math.max(2, Math.min(outH - pillH - 2, fy + 2));

      const collides = (x, y) =>
        placedBadges.some((b) => !(x + pw + 2 < b.x || x > b.x + b.w + 2 || y + pillH + 2 < b.y || y > b.y + b.h + 2));
      for (let attempt = 0; attempt < 4 && collides(px, py); attempt += 1) {
        if (px + pw + 6 < outW - pw) px += pw + 4;
        else py = Math.min(outH - pillH - 2, py + pillH + 3);
      }
      placedBadges.push({ x: px, y: py, w: pw, h: pillH });

      ctx.fillStyle = bgColor;
      drawRoundedRectPath(ctx, px, py, pw, pillH, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + 6, py + pillH / 2 + 0.5);
      ctx.restore();
    };

    // 3. 幽灵墨迹外置轻标（已擦·XX秒前）
    if (flags.hasGhostInk) {
      ghosts.forEach((gh) => {
        if (!gh.bbox || !Array.isArray(gh.pathStrings) || gh.pathStrings.length === 0) return;
        const sr = canvasBBoxToScreenRect(gh.bbox, vp);
        if (!sr) return;
        const ox = ((sr.x - crop.x) / crop.w) * outW;
        const oy = ((sr.y - crop.y) / crop.h) * outH;
        const ow = (sr.w / crop.w) * outW;
        const oh = (sr.h / crop.h) * outH;
        if (ox + ow < 0 || oy + oh < 0 || ox > outW || oy > outH) return;
        const label = `已擦·${gh.time_label || '刚刚'}`;
        placeBadge(Math.max(2, ox), Math.max(2, oy), Math.max(12, ow), Math.max(12, oh), label, 'rgba(190, 18, 60, 0.72)');
      });
    }

    // 4. 时空虚线框与编号时间胶囊（自适应信噪比：密草稿旧簇省去虚线框，仅留轻量数字徽标）
    projectedGroups.forEach(({ g, planItem, box }) => {
      if (planItem.showBox) {
        ctx.save();
        ctx.strokeStyle = g.is_latest ? 'rgba(234, 88, 12, 0.92)' : 'rgba(29, 78, 216, 0.45)';
        ctx.lineWidth = g.is_latest ? 2.4 : 1.4;
        ctx.setLineDash(g.is_latest ? [8, 4] : [5, 4]);
        drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, 6);
        ctx.stroke();
        ctx.restore();
      }

      const label = String(planItem.badgeText || g.badge_text || g.marker || '');
      const bg = g.is_latest
        ? 'rgba(234, 88, 12, 0.92)'
        : (planItem.compactBadge ? 'rgba(71, 85, 105, 0.62)' : 'rgba(30, 64, 175, 0.78)');
      placeBadge(box.x, box.y, box.w, box.h, label, bg);
      flags.hasTemporalOverlay = true;
    });

    return flags;
  }

  /**
   * 去底纯墨双拼特写：当最新落笔直接压在印刷题干/下划线/选项上时，
   * 上格保留淡灰底图语境，下格纯白底只渲染该组手写矢量路径，彻底剥离下划线与印刷干扰。
   */
  function renderDeUnderlinedCloseup(canvases, screenW, screenH, crop, latestGroup, vp) {
    if (!latestGroup || !vp || typeof Path2D !== 'function') return null;
    const elsInGroup = Array.isArray(latestGroup.elements) ? latestGroup.elements : [];
    const paths = [];
    elsInGroup.forEach((el) => {
      const meta = state.strokeMetaMap.get(el);
      const pList =
        meta && Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
          ? meta.pathStrings
          : extractElementPathStrings(el);
      if (pList.length > 0) paths.push(...pList);
    });
    if (paths.length === 0) return null;

    const dprHints = canvases.map((c) => c.width / screenW).filter((r) => Number.isFinite(r) && r > 0);
    const backingDpr = dprHints.length > 0 ? Math.max(1, ...dprHints) : 1;
    const desiredScale = Math.max(2, Math.min(2.5, backingDpr));
    const maxPanelW = 900;
    const maxPanelH = 420;
    const scale = Math.min(desiredScale, maxPanelW / Math.max(1, crop.w), maxPanelH / Math.max(1, crop.h));
    const panelW = Math.max(160, Math.round(crop.w * scale));
    const panelH = Math.max(88, Math.round(crop.h * scale));
    const headH = 22;
    const gap = 6;
    const totalW = panelW + 8;
    const totalH = (headH + panelH) * 2 + gap + 8;

    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, totalW, totalH);

    const drawHeader = (y, text, bg) => {
      ctx.fillStyle = bg;
      drawRoundedRectPath(ctx, 4, y, panelW, headH, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 11px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 12, y + headH / 2 + 0.5);
    };

    // 上格：带原题位置语境（保留真实笔色，无伪着色覆盖）
    const topHeadY = 4;
    const topBodyY = topHeadY + headH;
    drawHeader(topHeadY, '① [后台辅助·学生不可见] 原题位置语境', '#475569');
    ctx.save();
    ctx.translate(4, topBodyY);
    ctx.beginPath();
    ctx.rect(0, 0, panelW, panelH);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, panelW, panelH);
    const rx = crop.x / screenW;
    const ry = crop.y / screenH;
    const rw = crop.w / screenW;
    const rh = crop.h / screenH;
    canvases.forEach((c) => {
      if (c.width > 0 && c.height > 0) {
        ctx.drawImage(
          c,
          rx * c.width,
          ry * c.height,
          Math.max(1, rw * c.width),
          Math.max(1, rh * c.height),
          0,
          0,
          panelW,
          panelH,
        );
      }
    });
    ctx.restore();

    // 下格：纯白底去印刷字纯手写（彻底剥离横线/选项文字/题干符号干扰，中性深墨色）
    const botHeadY = topBodyY + panelH + gap;
    const botBodyY = botHeadY + headH;
    drawHeader(botHeadY, '② [后台辅助·学生不可见] 去底纯手写（已剥离印刷横线与底图）', '#334155');
    ctx.save();
    ctx.translate(4, botBodyY);
    ctx.beginPath();
    ctx.rect(0, 0, panelW, panelH);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, panelW, panelH);
    if (applyWorldToOutputTransform(ctx, panelW, panelH, crop, vp)) {
      ctx.fillStyle = '#111827';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 0.85;
      paths.forEach((d) => {
        try {
          const p2d = new Path2D(d);
          ctx.fill(p2d);
          ctx.stroke(p2d);
        } catch (_) {}
      });
    }
    ctx.restore();

    return out.toDataURL('image/png');
  }

  function buildSemanticAnchorMap(groups) {
    const anchorMap = {
      clusters: (Array.isArray(groups) ? groups : []).map((g) => ({
        index: g.index,
        marker: g.marker,
        bbox: g.bbox,
      })),
      options: {},
      stem: null,
      figures: [],
    };
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return anchorMap;
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    if (!cardBox || !Number.isFinite(cardBox.x) || cardBox.w <= 0 || cardBox.h <= 0) {
      return anchorMap;
    }
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    regions.forEach((r) => {
      if (!r) return;
      const box = {
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(4, r.rw * cardBox.w),
        h: Math.max(4, r.rh * cardBox.h),
      };
      if (r.kind === 'stem') {
        anchorMap.stem = box;
      } else if (r.kind === 'option' && r.key) {
        anchorMap.options[String(r.key).toUpperCase()] = box;
      } else if (r.kind === 'figure') {
        anchorMap.figures.push(box);
      }
    });
    return anchorMap;
  }

  function renderCanvasesCrop(
    canvases,
    screenW,
    screenH,
    crop,
    {
      maxEdge = 1280,
      minZoomScale = 1,
      overlayGroups = null,
      ghostErases = null,
      colorChannels = false,
      boxesAndFlow = false,
      vp = null,
    } = {},
  ) {
    const dprHints = canvases.map((c) => c.width / screenW).filter((r) => Number.isFinite(r) && r > 0);
    const backingDpr = dprHints.length > 0 ? Math.max(1, ...dprHints) : 1;
    const desiredScale = crop.cropped ? Math.max(minZoomScale, Math.min(2, backingDpr)) : 1;
    const scale = Math.min(desiredScale, maxEdge / Math.max(1, Math.max(crop.w, crop.h)));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(crop.w * scale));
    out.height = Math.max(1, Math.round(crop.h * scale));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    const rx = crop.x / screenW;
    const ry = crop.y / screenH;
    const rw = crop.w / screenW;
    const rh = crop.h / screenH;
    canvases.forEach((c) => {
      if (c.width > 0 && c.height > 0) {
        ctx.drawImage(
          c,
          rx * c.width,
          ry * c.height,
          Math.max(1, rw * c.width),
          Math.max(1, rh * c.height),
          0,
          0,
          out.width,
          out.height,
        );
      }
    });
    let perceptualFlags = {
      hasTemporalOverlay: false,
      hasColorChannels: false,
      hasGhostInk: false,
      hasFlowArrows: false,
      hasHesitationHalo: false,
      hasCoordRuler: false,
      adaptiveDenseMode: false,
    };
    if (vp && (colorChannels || boxesAndFlow)) {
      perceptualFlags = drawPerceptualLayersOnCanvas(ctx, out.width, out.height, crop, vp, {
        groups: overlayGroups || [],
        ghostErases: ghostErases || [],
        colorChannels,
        boxesAndFlow,
      });
    }
    return { dataUrl: out.toDataURL('image/png'), ...perceptualFlags };
  }

  function scheduleHistoryFrameCapture({ force = false } = {}) {
    clearTimeout(state.historyFrameTimer);
    state.historyFrameTimer = setTimeout(() => {
      state.historyFrameTimer = null;
      captureHistoryFrameNow({ force });
    }, force ? 450 : 1600);
  }

  function captureHistoryFrameNow({ force = false } = {}) {
    if (!state.editor || !els.canvasHost) return;
    const activeEls = collectActiveStrokeElements();
    if (activeEls.length === 0) return;
    const now = Date.now();
    const last = state.canvasHistoryFrames[state.canvasHistoryFrames.length - 1];
    if (!force && last && now - last.at < 18_000 && Math.abs(activeEls.length - last.strokeCount) < 3) {
      return;
    }
    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length === 0) return;
    try {
      const vp = state.editor.viewport;
      const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
      const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
      const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
      const crop = computeTightSnapshotCrop(collectCanvasScreenRects(vp), screenW, screenH);
      const frame = renderCanvasesCrop(canvases, screenW, screenH, crop, { maxEdge: 440, minZoomScale: 1 });
      if (!frame.dataUrl) return;
      state.canvasHistoryFrames.push({ at: now, strokeCount: activeEls.length, dataUrl: frame.dataUrl });
      if (state.canvasHistoryFrames.length > 10) {
        state.canvasHistoryFrames = state.canvasHistoryFrames.slice(-10);
      }
    } catch (_) {
      /* ignore background thumbnail failure */
    }
  }

  function loadImageForCanvas(dataUrl) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  /**
   * 三格漫画式时间折叠：将关键历史帧 [较早 | 刚才 | 此刻] 拼成单张横幅给慢脑，
   * 仅占 1 张图成本，却能完整呈现做题思路的演变和涂改历程。
   */
  async function buildTemporalFilmstripDataUrl(currentCleanDataUrl, now = Date.now()) {
    const frames = state.canvasHistoryFrames;
    if (!currentCleanDataUrl || frames.length < 2) return '';
    const oldest = frames[0];
    if (!oldest || now - oldest.at < 18_000) return '';
    const midCandidate = frames.length >= 3 ? frames[Math.floor(frames.length / 2)] : frames[frames.length - 1];
    const fmtAge = window.WhiteboardCompanion?.formatRelativeAge || ((s) => `${s}秒前`);
    const panels = [
      { label: `① 较早 · ${fmtAge(Math.round((now - oldest.at) / 1000))}`, url: oldest.dataUrl },
      { label: `② 刚才 · ${fmtAge(Math.round((now - midCandidate.at) / 1000))}`, url: midCandidate.dataUrl },
      { label: '③ 此刻最新', url: currentCleanDataUrl },
    ];
    const imgs = await Promise.all(panels.map((p) => loadImageForCanvas(p.url)));
    if (imgs.some((im) => !im)) return '';

    const panelW = 400;
    const panelH = 260;
    const headH = 26;
    const gap = 8;
    const totalW = panelW * 3 + gap * 4;
    const totalH = headH + panelH + gap * 2;
    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, totalW, totalH);

    panels.forEach((panel, idx) => {
      const im = imgs[idx];
      const px = gap + idx * (panelW + gap);
      const py = gap;
      ctx.fillStyle = idx === 2 ? '#ea580c' : '#475569';
      drawRoundedRectPath(ctx, px, py, panelW, headH, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 12px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(panel.label, px + 10, py + headH / 2 + 0.5);

      const boxY = py + headH + 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px, boxY, panelW, panelH);
      const iw = Math.max(1, im.naturalWidth || im.width);
      const ih = Math.max(1, im.naturalHeight || im.height);
      const scale = Math.min(panelW / iw, panelH / ih);
      const dw = Math.round(iw * scale);
      const dh = Math.round(ih * scale);
      ctx.drawImage(im, px + Math.round((panelW - dw) / 2), boxY + Math.round((panelH - dh) / 2), dw, dh);
      ctx.strokeStyle = idx === 2 ? '#fb923c' : '#cbd5e1';
      ctx.lineWidth = idx === 2 ? 2 : 1;
      ctx.strokeRect(px + 0.5, boxY + 0.5, panelW - 1, panelH - 1);
    });
    return out.toDataURL('image/png');
  }

  const strokeDiffIds = new WeakMap();
  let nextStrokeDiffId = 1;

  function getStrokeDiffId(el) {
    if (!el || (typeof el !== 'object' && typeof el !== 'function')) return '';
    let id = strokeDiffIds.get(el);
    if (!id) {
      id = `s-${nextStrokeDiffId}`;
      nextStrokeDiffId += 1;
      strokeDiffIds.set(el, id);
    }
    return id;
  }

  function detectOffscreenElements(elementBoxes, viewportBounds, margin = 12) {
    const out = { above: 0, below: 0, left: 0, right: 0, total: 0 };
    if (!Array.isArray(elementBoxes) || elementBoxes.length === 0) return out;
    const vx = Number(viewportBounds?.x) || 0;
    const vy = Number(viewportBounds?.y) || 0;
    const vw = Math.max(1, Number(viewportBounds?.w) || 0);
    const vh = Math.max(1, Number(viewportBounds?.h) || 0);
    const m = Math.max(0, Number(margin) || 0);
    const vRight = vx + vw;
    const vBottom = vy + vh;
    elementBoxes.forEach((b) => {
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const bw = Math.max(0, Number(b.w) || 0);
      const bh = Math.max(0, Number(b.h) || 0);
      const isLeft = b.x + bw < vx - m;
      const isRight = b.x > vRight + m;
      const isAbove = b.y + bh < vy - m;
      const isBelow = b.y > vBottom + m;
      if (isLeft) out.left += 1;
      if (isRight) out.right += 1;
      if (isAbove) out.above += 1;
      if (isBelow) out.below += 1;
      if (isLeft || isRight || isAbove || isBelow) out.total += 1;
    });
    return out;
  }

  function computeCanvasSpatialDiff(prevEntries, currEntries, { recentErases = 0, recentUndos = 0 } = {}) {
    const currList = Array.isArray(currEntries) ? currEntries : [];
    const eraseBurst = (Number(recentErases) || 0) + (Number(recentUndos) || 0) >= 3;
    const collectZones = (list) => {
      const seen = new Set();
      const zones = [];
      list.forEach((item) => {
        const z = String(item?.zone || '').trim();
        if (z && !seen.has(z)) {
          seen.add(z);
          if (zones.length < 6) zones.push(z);
        }
      });
      return zones;
    };

    if (!Array.isArray(prevEntries)) {
      const addedZones = collectZones(currList);
      const addedCount = currList.length;
      let summary = '';
      if (addedCount > 0) {
        summary = `首次查看当前画布，共有 ${addedCount} 笔`;
        if (addedZones.length > 0) summary += `（分布在 ${addedZones.slice(0, 3).join('、')}）`;
      }
      return {
        has_changes: addedCount > 0 || eraseBurst,
        added_count: addedCount,
        removed_count: 0,
        added_zones: addedZones,
        removed_zones: [],
        summary,
        recent_erase_burst: eraseBurst,
      };
    }

    const prevMap = new Map();
    prevEntries.forEach((item) => {
      if (item && item.id) prevMap.set(item.id, item);
    });
    const currMap = new Map();
    currList.forEach((item) => {
      if (item && item.id) currMap.set(item.id, item);
    });

    const added = currList.filter((item) => item && item.id && !prevMap.has(item.id));
    const removed = prevEntries.filter((item) => item && item.id && !currMap.has(item.id));
    const addedZones = collectZones(added);
    const removedZones = collectZones(removed);
    const recentEraseBurst = eraseBurst || removed.length >= 3;
    const hasChanges = added.length > 0 || removed.length > 0 || recentEraseBurst;

    const parts = [];
    if (added.length > 0) {
      parts.push(`新增 ${added.length} 笔${addedZones.length > 0 ? `（落在 ${addedZones.slice(0, 3).join('、')}）` : ''}`);
    }
    if (removed.length > 0) {
      parts.push(`擦除/改写 ${removed.length} 笔${removedZones.length > 0 ? `（原在 ${removedZones.slice(0, 3).join('、')}）` : ''}`);
    } else if (recentEraseBurst) {
      parts.push('近期有连续擦改动作');
    }

    return {
      has_changes: hasChanges,
      added_count: added.length,
      removed_count: removed.length,
      added_zones: addedZones,
      removed_zones: removedZones,
      summary: parts.join('；').slice(0, 200),
      recent_erase_burst: recentEraseBurst,
    };
  }

  function shouldScheduleEntryGreeting({
    boardId = '',
    hasTips = false,
    hasUserMessages = false,
    strokeCount = 0,
    lastGreetingAt = 0,
    lastUserActivityAt = 0,
    unansweredCount = 0,
    nowMs = Date.now(),
    persona = 'lively',
    apiReady = true,
    panelOpen = true,
    alreadyGreetedBoard = false,
  } = {}) {
    if (!boardId || !apiReady || !panelOpen) return { allow: false, reason: 'unavailable' };
    if (String(persona || 'lively') === 'minimal') return { allow: false, reason: 'minimal_persona' };
    if (alreadyGreetedBoard || hasTips || hasUserMessages) return { allow: false, reason: 'already_present' };
    if (Number(unansweredCount || 0) >= 2) return { allow: false, reason: 'unanswered_backoff' };
    const lastGreet = Number(lastGreetingAt || 0);
    const now = Number(nowMs || 0);
    if (lastGreet > 0 && now >= lastGreet) {
      const cooldownMs = Number(strokeCount || 0) > 0 ? 60_000 : 180_000;
      const elapsed = now - lastGreet;
      const hadUserReplyAfterGreet = Number(lastUserActivityAt || 0) > lastGreet && Number(unansweredCount || 0) === 0;
      if (!hadUserReplyAfterGreet && elapsed < cooldownMs) {
        return { allow: false, reason: 'cooldown' };
      }
      if (hadUserReplyAfterGreet && elapsed < 45_000) {
        return { allow: false, reason: 'cooldown' };
      }
    }
    return { allow: true, reason: 'ok' };
  }

  function expandSameLineFocusElements(baseElements, allStrokeElements) {
    const base = Array.isArray(baseElements) ? baseElements.filter(Boolean) : [];
    const pool = Array.isArray(allStrokeElements) ? allStrokeElements.filter(Boolean) : [];
    if (base.length === 0 || pool.length <= base.length) return base;
    const getBox = (el) => {
      if (!el || typeof el.getBBox !== 'function') return null;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w < 0 || b.h < 0) return null;
      return b;
    };
    let minY = Infinity;
    let maxY = -Infinity;
    base.forEach((el) => {
      const b = getBox(el);
      if (!b) return;
      minY = Math.min(minY, b.y);
      maxY = Math.max(maxY, b.y + Math.max(1, b.h));
    });
    if (!Number.isFinite(minY)) return base;
    const bandH = Math.max(28, maxY - minY);
    const padY = Math.max(24, bandH * 0.65);
    const chosen = new Set(base);
    pool.forEach((el) => {
      if (chosen.has(el)) return;
      const b = getBox(el);
      if (!b) return;
      const cy = b.y + b.h / 2;
      if (cy >= minY - padY && cy <= maxY + padY) {
        chosen.add(el);
      }
    });
    return [...chosen];
  }

  async function captureViewportSnapshotForCompanion({ interactive = false, fullBoard = false, spatiotemporal = null } = {}) {
    if (!state.editor) {
      return {
        dataUrl: '',
        recentCloseupDataUrl: '',
        diagnosticOverlayDataUrl: '',
        hasTemporalOverlay: false,
        capturedStrokeElements: [],
        newStrokeElements: [],
        viewport: null,
        screenW: 0,
        screenH: 0,
        crop: null,
        capturedFullBoard: false,
        canvasBounds: null,
      };
    }
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
    const clonedVp = vp && typeof vp.getTemporaryClone === 'function' ? vp.getTemporaryClone() : null;
    const useVp = clonedVp || vp;

    const screenRects = collectCanvasScreenRects(useVp);
    const offscreenInfo = detectOffscreenElements(screenRects, { x: 0, y: 0, w: screenW, h: screenH });
    const crop = computeTightSnapshotCrop(screenRects, screenW, screenH);
    const fullCrop = { x: 0, y: 0, w: screenW, h: screenH, cropped: false };

    const stState = spatiotemporal || computeCanvasSpatiotemporalState(Date.now());
    const groups = Array.isArray(stState.groups) ? stState.groups : [];
    const latestGroup = stState.latestGroup || null;

    const capturedStrokeElements = collectActiveStrokeElements();
    const newStrokeElements = capturedStrokeElements.filter((el) => !state.seenStrokeElements.has(el));
    // 特写焦点优先瞄准「时间上最新的一批笔迹」(latestGroup)，即使自动巡检刚刚看过、用户随即追问依然精准聚焦
    let focusCandidates = [];
    if (latestGroup && Array.isArray(latestGroup.elements) && latestGroup.elements.length > 0) {
      focusCandidates = latestGroup.elements;
    } else if (newStrokeElements.length > 0) {
      focusCandidates = newStrokeElements;
    } else if (interactive) {
      focusCandidates = state.lastBatchStrokeElements.filter((el) => capturedStrokeElements.includes(el));
    }

    const anchorMap = buildSemanticAnchorMap(groups);
    if (
      fullBoard &&
      offscreenInfo.total > 0 &&
      state.editor.image &&
      typeof state.editor.image.getAllElements === 'function' &&
      typeof state.editor.image.setExportRectDirectly === 'function' &&
      typeof state.editor.image.getImportExportRect === 'function' &&
      window.jsdraw &&
      window.jsdraw.Rect2
    ) {
      const worldBoxes = state.editor.image
        .getAllElements()
        .map((el) => (el && typeof el.getBBox === 'function' ? el.getBBox() : null))
        .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0);
      if (worldBoxes.length > 0) {
        const pad = 28;
        const minX = Math.min(...worldBoxes.map((b) => b.x)) - pad;
        const minY = Math.min(...worldBoxes.map((b) => b.y)) - pad;
        const maxX = Math.max(...worldBoxes.map((b) => b.x + Math.max(1, b.w))) + pad;
        const maxY = Math.max(...worldBoxes.map((b) => b.y + Math.max(1, b.h))) + pad;
        const width = Math.max(200, maxX - minX);
        const height = Math.max(160, maxY - minY);
        const prevRect = state.editor.image.getImportExportRect();
        let fullDataUrl = '';
        try {
          state.editor.image.setExportRectDirectly(new window.jsdraw.Rect2(minX, minY, width, height));
          const rawFull = await exportCompositedPngDataUrl();
          fullDataUrl = rawFull ? await downscaleDataUrl(rawFull, 1440) : '';
        } catch (_) {
          fullDataUrl = '';
        } finally {
          if (prevRect) {
            try {
              state.editor.image.setExportRectDirectly(prevRect);
            } catch (_) {
              /* ignore restore failure */
            }
          }
        }
        if (fullDataUrl) {
          return {
            dataUrl: fullDataUrl,
            recentCloseupDataUrl: '',
            diagnosticOverlayDataUrl: '',
            hasTemporalOverlay: false,
            perceptualLayers: {
              clean_main_canvas: true,
              diagnostic_overlay: false,
              figure_anchors: anchorMap.figures.length > 0,
            },
            capturedStrokeElements,
            newStrokeElements,
            viewport: clonedVp,
            screenW,
            screenH,
            crop: fullCrop,
            capturedFullBoard: true,
            canvasBounds: { minX, minY, width, height },
            anchorMap,
          };
        }
      }
    }

    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length > 0) {
      try {
        const ghostErases = Array.isArray(stState.ghostErases) ? stState.ghostErases : [];
        // 图 1：学生真实原画布（100% 保留真实笔色与完整式子，零伪色覆盖、零框线遮挡）
        const renderedMain = renderCanvasesCrop(canvases, screenW, screenH, crop, {
          maxEdge: 1280,
          minZoomScale: 1.5,
          colorChannels: false,
          boxesAndFlow: false,
        });
        const cleanMainForFilmstrip =
          state.canvasHistoryFrames.length >= 2
            ? renderCanvasesCrop(canvases, screenW, screenH, crop, { maxEdge: 440, minZoomScale: 1 }).dataUrl
            : '';
        let recentCloseupDataUrl = '';
        let diagnosticOverlayDataUrl = '';
        let hasInkOnlyCloseup = false;
        let diagFlags = {
          hasTemporalOverlay: false,
          hasColorChannels: false,
          hasGhostInk: false,
          hasFlowArrows: false,
          hasHesitationHalo: false,
          hasCoordRuler: false,
          adaptiveDenseMode: false,
        };
        const overlapsCard = Boolean(
          latestGroup &&
          (
            latestGroup.location === 'on_stem' ||
            String(latestGroup.location || '').startsWith('on_option') ||
            String(latestGroup.location || '').startsWith('on_blank')
          ),
        );
        // 图 2A：最新落笔压在印刷题卡/横线/选项上时，发送包含同一行完整语境的去底双拼图（剥离印刷干扰）
        if (overlapsCard && focusCandidates.length > 0) {
          const lineFocusEls = expandSameLineFocusElements(focusCandidates, capturedStrokeElements);
          const allFocusRects = lineFocusEls
            .map((el) => elementToScreenRect(el, useVp))
            .filter(Boolean);
          const meaningfulFocusRects = allFocusRects.filter(
            (r) => r.canvasBBox && Math.max(r.canvasBBox.w, r.canvasBBox.h) >= 4,
          );
          const targetRects = meaningfulFocusRects.length > 0 ? meaningfulFocusRects : allFocusRects;
          if (targetRects.length > 0) {
            const closeupCrop = computeTightSnapshotCrop(
              targetRects.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h })),
              screenW,
              screenH,
              { pad: 52, minW: 260, minH: 140, maxAreaRatio: 0.78 },
            );
            const lineGroup = latestGroup ? { ...latestGroup, elements: lineFocusEls } : { elements: lineFocusEls };
            const dualInkUrl = renderDeUnderlinedCloseup(canvases, screenW, screenH, closeupCrop, lineGroup, useVp);
            if (dualInkUrl) {
              recentCloseupDataUrl = dualInkUrl;
              hasInkOnlyCloseup = true;
            }
          }
        }
        // 图 2B：空白手写区有手写或近期擦改时，发送全画布后台诊断层（标注先后顺序/擦除残影/刻度，供 AI 拼出整题图景）
        if (!recentCloseupDataUrl && (groups.length > 0 || ghostErases.length > 0)) {
          const renderedDiag = renderCanvasesCrop(canvases, screenW, screenH, crop, {
            maxEdge: 1120,
            minZoomScale: 1.4,
            overlayGroups: groups,
            ghostErases,
            colorChannels: groups.length > 0,
            boxesAndFlow: true,
            vp: useVp,
          });
          diagnosticOverlayDataUrl = renderedDiag.dataUrl || '';
          diagFlags = renderedDiag;
        }
        return {
          dataUrl: renderedMain.dataUrl,
          cleanMainForFilmstrip,
          recentCloseupDataUrl,
          diagnosticOverlayDataUrl,
          hasTemporalOverlay: diagFlags.hasTemporalOverlay,
          perceptualLayers: {
            clean_main_canvas: true,
            diagnostic_overlay: Boolean(diagnosticOverlayDataUrl),
            color_channels: Boolean(diagFlags.hasColorChannels),
            ghost_ink: Boolean(diagFlags.hasGhostInk),
            flow_arrows: Boolean(diagFlags.hasFlowArrows),
            hesitation_halo: Boolean(diagFlags.hasHesitationHalo),
            temporal_overlay: Boolean(diagFlags.hasTemporalOverlay),
            coord_ruler: Boolean(diagFlags.hasCoordRuler),
            adaptive_dense_mode: Boolean(diagFlags.adaptiveDenseMode),
            ink_only_closeup: Boolean(hasInkOnlyCloseup),
            figure_anchors: anchorMap.figures.length > 0,
          },
          capturedStrokeElements,
          newStrokeElements,
          viewport: clonedVp,
          screenW,
          screenH,
          crop,
          capturedFullBoard: false,
          canvasBounds: null,
          anchorMap,
        };
      } catch (_) {
        /* fallback to js-draw export */
      }
    }
    const fallbackUrl = await exportCompositedPngDataUrl();
    return {
      dataUrl: fallbackUrl,
      recentCloseupDataUrl: '',
      diagnosticOverlayDataUrl: '',
      hasTemporalOverlay: false,
      perceptualLayers: {
        clean_main_canvas: true,
        diagnostic_overlay: false,
        figure_anchors: anchorMap.figures.length > 0,
      },
      capturedStrokeElements,
      newStrokeElements,
      viewport: clonedVp,
      screenW,
      screenH,
      crop: fullCrop,
      capturedFullBoard: false,
      canvasBounds: null,
      anchorMap,
    };
  }

  function classifyStrokesAgainstQuestionCard(cardBox, regions, strokeBoxes, newStrokeBoxes = null) {
    if (!cardBox || !Number.isFinite(cardBox.x) || !Number.isFinite(cardBox.y) || cardBox.w <= 0 || cardBox.h <= 0) {
      return null;
    }
    const strokes = Array.isArray(strokeBoxes)
      ? strokeBoxes.filter((s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.w >= 0 && s.h >= 0)
      : [];
    if (strokes.length === 0) {
      return {
        total_strokes: 0,
        on_options: [],
        on_stem_strokes: 0,
        below_card_strokes: 0,
        latest_location: 'none',
        summary: '',
      };
    }

    const regList = Array.isArray(regions) ? regions : [];
    const blankRegions = regList
      .filter((r) => r && r.kind === 'blank')
      .map((r, idx) => ({
        index: Number(r.index || (idx + 1)),
        slot_kind: String(r.slot_kind || 'parens'),
        label: String(r.label || (r.slot_kind === 'underline' ? '题干横线作答空' : '题干括号作答区')),
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(12, r.rw * cardBox.w),
        h: Math.max(14, r.rh * cardBox.h),
      }));
    const optionRegions = regList
      .filter((r) => r && r.kind === 'option' && r.key)
      .map((r) => ({
        key: String(r.key),
        text: String(r.text || '').trim().slice(0, 60),
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(1, r.rw * cardBox.w),
        h: Math.max(1, r.rh * cardBox.h),
      }));
    const stemReg = regList.find((r) => r && r.kind === 'stem');
    const stemRect = stemReg
      ? {
          x: cardBox.x + stemReg.rx * cardBox.w,
          y: cardBox.y + stemReg.ry * cardBox.h,
          w: Math.max(1, stemReg.rw * cardBox.w),
          h: Math.max(1, stemReg.rh * cardBox.h),
        }
      : cardBox;

    const overlapArea = (a, b) => {
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      return ix * iy;
    };

    const describeStemZone = (cx) => {
      const rel = (cx - stemRect.x) / Math.max(1, stemRect.w);
      if (rel < 0.36) return '题干左侧';
      if (rel < 0.68) return '题干中部';
      return '题干右侧';
    };

    const classifySingle = (sb) => {
      const cx = sb.x + sb.w / 2;
      const cy = sb.y + sb.h / 2;
      const strokeBox = { x: sb.x, y: sb.y, w: Math.max(4, sb.w), h: Math.max(4, sb.h) };

      // 优先探测选择题括号作答区 / 填空横线作答空（允许手写字母略大于印刷括号）
      let matchedBlank = null;
      let bestBlankScore = -1;
      blankRegions.forEach((blank) => {
        const padX = Math.max(16, blank.w * 0.45);
        const padY = Math.max(14, blank.h * 0.65);
        const expanded = {
          x: blank.x - padX,
          y: blank.y - padY,
          w: blank.w + padX * 2,
          h: blank.h + padY * 2,
        };
        const ov = overlapArea(strokeBox, expanded);
        const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
        if (ov <= 0 && !inside) return;
        const exactOv = overlapArea(strokeBox, blank);
        const bCx = blank.x + blank.w / 2;
        const bCy = blank.y + blank.h / 2;
        const distSq = (cx - bCx) * (cx - bCx) + (cy - bCy) * (cy - bCy);
        const score = exactOv * 1200 + ov * 12 + (inside ? 600 : 0) - distSq * 0.01;
        if (score > bestBlankScore) {
          bestBlankScore = score;
          matchedBlank = blank;
        }
      });
      if (matchedBlank) {
        const zoneLabel = blankRegions.length > 1
          ? `题干第 ${matchedBlank.index} 个作答空`
          : matchedBlank.label;
        return { kind: 'blank', blank: matchedBlank, option: null, location: `on_blank:${matchedBlank.index}`, zone: zoneLabel };
      }

      let matchedOpt = null;
      let bestScore = -1;
      optionRegions.forEach((opt) => {
        const padX = Math.max(16, cardBox.w * 0.025);
        const padY = Math.max(10, opt.h * 0.4);
        const expanded = {
          x: opt.x - padX,
          y: opt.y - padY,
          w: opt.w + padX * 2,
          h: opt.h + padY * 2,
        };
        const ov = overlapArea(strokeBox, expanded);
        const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
        if (ov <= 0 && !inside) return;
        const exactOv = overlapArea(strokeBox, opt);
        const optCx = opt.x + opt.w / 2;
        const optCy = opt.y + opt.h / 2;
        const distSq = (cx - optCx) * (cx - optCx) + (cy - optCy) * (cy - optCy);
        const score = exactOv * 1000 + ov * 10 + (inside ? 500 : 0) - distSq * 0.01;
        if (score > bestScore) {
          bestScore = score;
          matchedOpt = opt;
        }
      });

      if (matchedOpt) {
        return { kind: 'option', option: matchedOpt, location: `on_option:${matchedOpt.key}`, zone: '' };
      }

      const stemExpanded = {
        x: stemRect.x - 10,
        y: stemRect.y - 8,
        w: stemRect.w + 20,
        h: stemRect.h + 16,
      };
      const cardExpanded = {
        x: cardBox.x - 10,
        y: cardBox.y - 8,
        w: cardBox.w + 20,
        h: cardBox.h + 16,
      };
      if (overlapArea(strokeBox, stemExpanded) > 0 || overlapArea(strokeBox, cardExpanded) > 0) {
        return { kind: 'stem', option: null, location: 'on_stem', zone: describeStemZone(cx) };
      }
      if (cy > cardBox.y + cardBox.h + 4) {
        return { kind: 'below', option: null, location: 'below_card', zone: '题卡下方手写区' };
      }
      return { kind: 'around', option: null, location: 'around_card', zone: '题卡旁边空白区' };
    };

    const hasMeaningful = strokes.some((s) => Math.max(s.w, s.h) >= 4);
    const blankCounts = new Map();
    const optionCounts = new Map();
    let onStemStrokes = 0;
    let belowCardStrokes = 0;
    let latestLocation = 'around_card';
    let latestOption = null;
    let latestBlank = null;
    let latestZone = '';

    strokes.forEach((sb) => {
      const cls = classifySingle(sb);
      const isTinyDot = hasMeaningful && Math.max(sb.w, sb.h) < 4;
      if (cls.kind === 'blank' && cls.blank) {
        const prev = blankCounts.get(cls.blank.index) || {
          index: cls.blank.index,
          slot_kind: cls.blank.slot_kind,
          label: cls.zone,
          strokes: 0,
        };
        prev.strokes += 1;
        blankCounts.set(cls.blank.index, prev);
        onStemStrokes += 1;
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestBlank = prev;
          latestOption = null;
          latestZone = cls.zone;
        }
        return;
      }
      if (cls.kind === 'option' && cls.option) {
        const prev = optionCounts.get(cls.option.key) || { key: cls.option.key, text: cls.option.text, strokes: 0 };
        prev.strokes += 1;
        optionCounts.set(cls.option.key, prev);
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestOption = prev;
          latestBlank = null;
          latestZone = '';
        }
        return;
      }
      if (cls.kind === 'stem') {
        onStemStrokes += 1;
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestOption = null;
          latestBlank = null;
          latestZone = cls.zone;
        }
        return;
      }
      if (cls.kind === 'below') {
        belowCardStrokes += 1;
      }
      if (!isTinyDot) {
        latestLocation = cls.location;
        latestOption = null;
        latestBlank = null;
        latestZone = cls.zone;
      }
    });

    const onBlanks = Array.from(blankCounts.values());
    const onOptions = Array.from(optionCounts.values());
    let summary = '';
    if (latestBlank) {
      summary = `最新笔迹落在「${latestBlank.label}」内`;
    } else if (latestOption) {
      const optDesc = latestOption.text ? `选项 ${latestOption.key}（${latestOption.text}）` : `选项 ${latestOption.key}`;
      summary = `最新笔迹落在题卡「${optDesc}」区域上`;
    } else if (latestLocation === 'on_stem') {
      summary = latestZone ? `最新笔迹直接标注在题卡${latestZone}上` : '最新笔迹直接标注在题卡题干区域上';
    } else if (latestLocation === 'below_card') {
      summary = '最新笔迹写在题卡下方手写区';
    } else {
      summary = '最新笔迹落在题卡旁边空白区';
    }

    const out = {
      total_strokes: strokes.length,
      on_blanks: onBlanks,
      on_options: onOptions,
      on_stem_strokes: onStemStrokes,
      below_card_strokes: belowCardStrokes,
      latest_location: latestLocation,
      answer_zone_hit: latestBlank ? 'blank' : (latestOption ? 'option' : ''),
      answer_zone_detail: latestBlank
        ? latestBlank.label
        : (latestOption ? `选项 ${latestOption.key} 附近` : ''),
      summary,
    };

    if (Array.isArray(newStrokeBoxes) && newStrokeBoxes.length > 0) {
      const validNew = newStrokeBoxes.filter(
        (s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.w >= 0 && s.h >= 0,
      );
      const meaningfulNew = validNew.filter((s) => Math.max(s.w, s.h) >= 4);
      const effectiveNew = meaningfulNew.length > 0 ? meaningfulNew : validNew;
      if (effectiveNew.length > 0) {
        const lastNewCls = classifySingle(effectiveNew[effectiveNew.length - 1]);
        let newDesc = '';
        if (lastNewCls.kind === 'blank' && lastNewCls.blank) {
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在「${lastNewCls.zone}」内`;
          out.answer_zone_hit = 'blank';
          out.answer_zone_detail = lastNewCls.zone;
        } else if (lastNewCls.kind === 'option' && lastNewCls.option) {
          const optText = lastNewCls.option.text
            ? `选项 ${lastNewCls.option.key}（${lastNewCls.option.text}）`
            : `选项 ${lastNewCls.option.key}`;
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在题卡「${optText}」区域上`;
          out.answer_zone_hit = 'option';
          out.answer_zone_detail = `选项 ${lastNewCls.option.key} 附近`;
        } else if (lastNewCls.kind === 'stem') {
          newDesc = `本次新增 ${effectiveNew.length} 笔，直接写在${lastNewCls.zone || '题卡题干区域'}上`;
        } else if (lastNewCls.kind === 'below') {
          newDesc = `本次新增 ${effectiveNew.length} 笔，写在题卡下方手写区`;
        } else {
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在题卡旁边空白区`;
        }
        out.new_strokes_count = effectiveNew.length;
        out.new_strokes_location = lastNewCls.location;
        out.new_strokes_zone = lastNewCls.zone || '';
        out.new_strokes_summary = newDesc;
      }
    }

    return out;
  }

  function collectCanvasSpatialContext(
    newStrokeElements = null,
    spatiotemporal = null,
    hasTemporalOverlay = false,
    perceptualLayers = null,
  ) {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return null;
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost?.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost?.clientHeight || 600));
    const newSet = Array.isArray(newStrokeElements) ? new Set(newStrokeElements) : null;
    const strokeBoxes = [];
    const newStrokeBoxes = [];
    const strokeScreenBoxes = [];
    elements.forEach((el) => {
      if (!el || el === cardEl || typeof el.getBBox !== 'function') return;
      if (isQuestionCardComponent(el)) return;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const box = { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
      strokeBoxes.push(box);
      if (newSet && newSet.has(el)) {
        newStrokeBoxes.push(box);
      }
      if (vp) {
        const sr = elementToScreenRect(el, vp);
        if (sr) strokeScreenBoxes.push({ x: sr.x, y: sr.y, w: sr.w, h: sr.h });
      }
    });
    const offscreen = vp
      ? detectOffscreenElements(strokeScreenBoxes, { x: 0, y: 0, w: screenW, h: screenH })
      : { above: 0, below: 0, left: 0, right: 0, total: 0 };

    const st = spatiotemporal || computeCanvasSpatiotemporalState(Date.now());
    const clusters = (Array.isArray(st?.groups) ? st.groups : []).map((g) => ({
      index: g.index,
      marker: g.marker,
      is_latest: Boolean(g.is_latest),
      stroke_count: g.stroke_count,
      location: g.location,
      zone: g.zone,
      relative_to_latest: String(g.relative_to_latest || ''),
      rework_count: Number(g.rework_count || 0),
      hesitant: Boolean(g.hesitant),
      hesitation_note: String(g.hesitation_note || ''),
      timestamp_known: Boolean(g.timestamp_known),
      age_seconds: g.age_seconds,
      time_label: g.time_label,
      badge_text: g.badge_text,
      bbox: g.bbox,
    }));
    const latestCluster = clusters.length > 0 ? clusters[clusters.length - 1] : null;
    const temporalFields = {
      clusters,
      latest_cluster: latestCluster,
      recent_erases_trail: Array.isArray(st?.recentErases) ? st.recentErases : [],
      timeline_summary: String(st?.timelineSummary || ''),
      has_temporal_overlay: Boolean(hasTemporalOverlay),
      perceptual_layers: perceptualLayers || null,
    };

    if (!cardEl || typeof cardEl.getBBox !== 'function') {
      if (offscreen.total > 0 || clusters.length > 0) {
        return {
          total_strokes: strokeBoxes.length,
          on_options: [],
          on_stem_strokes: 0,
          below_card_strokes: 0,
          latest_location: latestCluster?.location || '',
          summary: clusters.length > 0 ? `自由白板上共有 ${strokeBoxes.length} 笔手写内容` : '',
          ...(offscreen.total > 0 ? { offscreen } : {}),
          ...temporalFields,
        };
      }
      return null;
    }
    const cardBox = cardEl.getBBox();
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const out = classifyStrokesAgainstQuestionCard(cardBox, state.questionCardRegions, strokeBoxes, newStrokeBoxes);
    if (!out) return null;
    if (offscreen.total > 0) {
      out.offscreen = offscreen;
    }
    return { ...out, ...temporalFields };
  }

  function detectLatestStrokeAnswerSlot() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return null;
    }
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    if (regions.length === 0) return null;
    const hasAnswerSlots = regions.some((r) => r && (r.kind === 'blank' || r.kind === 'option'));
    if (!hasAnswerSlots) return null;
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    if (!cardEl || typeof cardEl.getBBox !== 'function') return null;
    const cardBox = cardEl.getBBox();
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;

    let latestBox = null;
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      const el = elements[i];
      if (!el || el === cardEl || isQuestionCardComponent(el) || typeof el.getBBox !== 'function') continue;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      latestBox = { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
      break;
    }
    if (!latestBox) return null;

    const res = classifyStrokesAgainstQuestionCard(cardBox, regions, [latestBox], [latestBox]);
    if (!res || !res.answer_zone_hit) return null;
    return {
      zone: res.answer_zone_hit,
      target: res.answer_zone_detail || (res.answer_zone_hit === 'blank' ? '题干作答空' : '选项附近'),
    };
  }

  function buildStrokeDiffEntries() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    const blankRegions = cardBox
      ? regions
          .filter((r) => r && r.kind === 'blank')
          .map((r, idx) => {
            const bw = Math.max(12, r.rw * cardBox.w);
            const bh = Math.max(14, r.rh * cardBox.h);
            const padX = Math.max(16, bw * 0.45);
            const padY = Math.max(14, bh * 0.65);
            return {
              label: String(r.label || (r.slot_kind === 'underline' ? '题干横线作答空' : '题干括号作答区')),
              index: Number(r.index || (idx + 1)),
              x: cardBox.x + r.rx * cardBox.w - padX,
              y: cardBox.y + r.ry * cardBox.h - padY,
              w: bw + padX * 2,
              h: bh + padY * 2,
            };
          })
      : [];
    const optionRegions = cardBox
      ? regions
          .filter((r) => r && r.kind === 'option' && r.key)
          .map((r) => ({
            key: String(r.key),
            x: cardBox.x + r.rx * cardBox.w - Math.max(16, cardBox.w * 0.025),
            y: cardBox.y + r.ry * cardBox.h - Math.max(10, r.rh * cardBox.h * 0.4),
            w: Math.max(1, r.rw * cardBox.w) + Math.max(16, cardBox.w * 0.025) * 2,
            h: Math.max(1, r.rh * cardBox.h) + Math.max(10, r.rh * cardBox.h * 0.4) * 2,
          }))
      : [];

    const resolveZone = (b) => {
      if (!cardBox || !b) return '画布手写区';
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      for (let i = 0; i < blankRegions.length; i += 1) {
        const blk = blankRegions[i];
        if (cx >= blk.x && cx <= blk.x + blk.w && cy >= blk.y && cy <= blk.y + blk.h) {
          return blankRegions.length > 1 ? `题干第 ${blk.index} 空` : blk.label;
        }
      }
      for (let i = 0; i < optionRegions.length; i += 1) {
        const opt = optionRegions[i];
        if (cx >= opt.x && cx <= opt.x + opt.w && cy >= opt.y && cy <= opt.y + opt.h) {
          return `选项 ${opt.key}`;
        }
      }
      if (cx >= cardBox.x - 10 && cx <= cardBox.x + cardBox.w + 10 && cy >= cardBox.y - 8 && cy <= cardBox.y + cardBox.h + 8) {
        const rel = (cx - cardBox.x) / Math.max(1, cardBox.w);
        if (rel < 0.36) return '题干左侧';
        if (rel < 0.68) return '题干中部';
        return '题干右侧';
      }
      if (cy > cardBox.y + cardBox.h + 4) return '题卡下方手写区';
      return '题卡旁边空白区';
    };

    const entries = [];
    elements.forEach((el) => {
      if (!el || el === cardEl || typeof el.getBBox !== 'function' || isQuestionCardComponent(el)) return;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      if (Math.max(b.w, b.h) < 4) return;
      entries.push({ id: getStrokeDiffId(el), zone: resolveZone(b) });
    });
    return entries;
  }

  function clearSpatialPins() {
    state.spatialPins = [];
    if (els.pinLayer) els.pinLayer.innerHTML = '';
  }

  function clearVisualCues() {
    clearTimeout(state.ephemeralCueTimer);
    state.ephemeralCueTimer = null;
    state.ephemeralCues = [];
    if (els.cueOverlay) els.cueOverlay.innerHTML = '';
  }

  function normPointToCanvasWorld(normX, normY, captureInfo) {
    const nx = Math.max(0, Math.min(1000, Number(normX) || 500));
    const ny = Math.max(0, Math.min(1000, Number(normY) || 500));
    const hasScreen = Boolean(captureInfo && captureInfo.screenW > 0 && captureInfo.screenH > 0);
    if (
      captureInfo &&
      captureInfo.canvasBounds &&
      captureInfo.canvasBounds.width > 0 &&
      captureInfo.canvasBounds.height > 0
    ) {
      return {
        canvasX: captureInfo.canvasBounds.minX + (nx / 1000) * captureInfo.canvasBounds.width,
        canvasY: captureInfo.canvasBounds.minY + (ny / 1000) * captureInfo.canvasBounds.height,
        normX: nx,
        normY: ny,
      };
    }
    const crop =
      captureInfo && captureInfo.crop && captureInfo.crop.w > 0 && captureInfo.crop.h > 0
        ? captureInfo.crop
        : (hasScreen ? { x: 0, y: 0, w: captureInfo.screenW, h: captureInfo.screenH } : null);
    const sx = crop ? crop.x + (nx / 1000) * crop.w : nx;
    const sy = crop ? crop.y + (ny / 1000) * crop.h : ny;
    if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
      const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
      if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
        return {
          canvasX: worldPt.x,
          canvasY: worldPt.y,
          normX: (sx / captureInfo.screenW) * 1000,
          normY: (sy / captureInfo.screenH) * 1000,
        };
      }
    }
    return {
      canvasX: NaN,
      canvasY: NaN,
      normX: hasScreen ? (sx / captureInfo.screenW) * 1000 : nx,
      normY: hasScreen ? (sy / captureInfo.screenH) * 1000 : ny,
    };
  }

  function resolveCueScreenPoint(pt) {
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 600) : 600;
    if (
      state.editor &&
      state.editor.viewport &&
      window.jsdraw &&
      window.jsdraw.Vec2 &&
      Number.isFinite(pt.canvasX) &&
      Number.isFinite(pt.canvasY)
    ) {
      const s = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(pt.canvasX, pt.canvasY));
      if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) {
        return { x: s.x, y: s.y };
      }
    }
    return { x: (pt.normX / 1000) * stageW, y: (pt.normY / 1000) * stageH };
  }

  function renderVisualCues() {
    if (!els.cueOverlay) return;
    const ns = 'http://www.w3.org/2000/svg';
    els.cueOverlay.innerHTML = '';
    if (!Array.isArray(state.ephemeralCues) || state.ephemeralCues.length === 0) return;

    const appendLabel = (group, x, y, text, isLink) => {
      if (!text) return;
      const safeText = String(text).slice(0, 22);
      const pillW = Math.max(44, safeText.length * 11 + 16);
      const pillH = 22;
      const px = Math.max(6, x - pillW / 2);
      const py = Math.max(6, y - pillH - 8);
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', String(px));
      rect.setAttribute('y', String(py));
      rect.setAttribute('width', String(pillW));
      rect.setAttribute('height', String(pillH));
      rect.setAttribute('rx', '6');
      rect.setAttribute('class', `wb-cue-pill-bg${isLink ? ' is-link' : ''}`);
      const labelEl = document.createElementNS(ns, 'text');
      labelEl.setAttribute('x', String(px + pillW / 2));
      labelEl.setAttribute('y', String(py + pillH / 2 + 4));
      labelEl.setAttribute('text-anchor', 'middle');
      labelEl.setAttribute('class', 'wb-cue-pill-text');
      labelEl.textContent = safeText;
      group.append(rect, labelEl);
    };

    state.ephemeralCues.forEach((cue) => {
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('class', `wb-cue-group${cue.fading ? ' is-fading' : ''}`);
      if (cue.kind === 'pulse_ring') {
        const p = resolveCueScreenPoint(cue.p1);
        const r = Math.max(18, Math.min(72, Number(cue.r) || 34));
        const outer = document.createElementNS(ns, 'circle');
        outer.setAttribute('cx', String(p.x));
        outer.setAttribute('cy', String(p.y));
        outer.setAttribute('r', String(r));
        outer.setAttribute('class', 'wb-cue-ring-outer');
        const ring = document.createElementNS(ns, 'circle');
        ring.setAttribute('cx', String(p.x));
        ring.setAttribute('cy', String(p.y));
        ring.setAttribute('r', String(r));
        ring.setAttribute('class', 'wb-cue-ring');
        g.append(outer, ring);
        appendLabel(g, p.x, p.y - r, cue.label, false);
      } else if (cue.kind === 'dashed_guide') {
        const p1 = resolveCueScreenPoint(cue.p1);
        const p2 = resolveCueScreenPoint(cue.p2);
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', String(p1.x));
        line.setAttribute('y1', String(p1.y));
        line.setAttribute('x2', String(p2.x));
        line.setAttribute('y2', String(p2.y));
        line.setAttribute('class', 'wb-cue-guide');
        g.append(line);
        appendLabel(g, (p1.x + p2.x) / 2, Math.min(p1.y, p2.y), cue.label, false);
      } else if (cue.kind === 'link_focus') {
        const p1 = resolveCueScreenPoint(cue.p1);
        const p2 = resolveCueScreenPoint(cue.p2);
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2 - Math.min(36, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.22);
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`);
        path.setAttribute('class', 'wb-cue-link');
        const c1 = document.createElementNS(ns, 'circle');
        c1.setAttribute('cx', String(p1.x));
        c1.setAttribute('cy', String(p1.y));
        c1.setAttribute('r', '5.5');
        c1.setAttribute('class', 'wb-cue-dot');
        const c2 = document.createElementNS(ns, 'circle');
        c2.setAttribute('cx', String(p2.x));
        c2.setAttribute('cy', String(p2.y));
        c2.setAttribute('r', '5.5');
        c2.setAttribute('class', 'wb-cue-dot');
        g.append(path, c1, c2);
        appendLabel(g, mx, my, cue.label, true);
      }
      els.cueOverlay.appendChild(g);
    });
  }

  function repositionVisualCues() {
    if (state.ephemeralCues.length > 0) renderVisualCues();
  }

  function resolveCueEndpoint(anchorSpec, normX, normY, captureInfo) {
    const resolver = window.WhiteboardCompanion?.resolveSemanticAnchorPoint;
    if (anchorSpec && typeof resolver === 'function' && captureInfo?.anchorMap) {
      const hit = resolver(anchorSpec, captureInfo.anchorMap);
      if (hit && Number.isFinite(hit.canvasX) && Number.isFinite(hit.canvasY)) {
        return {
          canvasX: hit.canvasX,
          canvasY: hit.canvasY,
          normX: Number.isFinite(Number(normX)) ? Number(normX) : 500,
          normY: Number.isFinite(Number(normY)) ? Number(normY) : 500,
          radius: hit.radius,
          matchedAnchor: hit.matched,
        };
      }
    }
    if (normX == null || normY == null || !Number.isFinite(Number(normX)) || !Number.isFinite(Number(normY))) {
      return null;
    }
    return normPointToCanvasWorld(normX, normY, captureInfo);
  }

  function showVisualCues(rawCues, captureInfo) {
    if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
    clearVisualCues();
    const mapped = [];
    rawCues.slice(0, 2).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const kind = String(item.kind || '').trim();
      const label = String(item.label || '').trim().slice(0, 24);
      if (kind === 'pulse_ring') {
        const p1 = resolveCueEndpoint(item.target, item.x, item.y, captureInfo);
        if (!p1) return;
        const explicitR = item.r != null && Number.isFinite(Number(item.r)) ? Number(item.r) : null;
        const r = Math.max(18, Math.min(72, explicitR || p1.radius || 34));
        mapped.push({
          kind,
          p1,
          r,
          label,
          fading: false,
        });
      } else if (kind === 'dashed_guide' || kind === 'link_focus') {
        const fromSpec = item.from || item.figure_from || '';
        const toSpec = item.to || item.figure_to || '';
        const p1 = resolveCueEndpoint(fromSpec, item.x1, item.y1, captureInfo);
        const p2 = resolveCueEndpoint(toSpec, item.x2, item.y2, captureInfo);
        if (!p1 || !p2) return;
        mapped.push({
          kind,
          p1,
          p2,
          label,
          fading: false,
        });
      }
    });
    if (mapped.length === 0) return [];
    state.ephemeralCues = mapped;
    renderVisualCues();
    state.ephemeralCueTimer = setTimeout(() => {
      state.ephemeralCues.forEach((c) => { c.fading = true; });
      renderVisualCues();
      state.ephemeralCueTimer = setTimeout(() => {
        clearVisualCues();
      }, 650);
    }, 7_500);
    return mapped.map((c) => ({ ...c, fading: false }));
  }

  function replayVisualCues(mappedCues) {
    if (!Array.isArray(mappedCues) || mappedCues.length === 0) return;
    clearVisualCues();
    state.ephemeralCues = mappedCues.map((c) => ({ ...c, fading: false }));
    renderVisualCues();
    state.ephemeralCueTimer = setTimeout(() => {
      state.ephemeralCues.forEach((c) => { c.fading = true; });
      renderVisualCues();
      state.ephemeralCueTimer = setTimeout(() => {
        clearVisualCues();
      }, 650);
    }, 7_500);
  }

  function positionPinElement(pin, el) {
    if (!el || !els.canvasStage) return;
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 600;
    let sx = (pin.normX / 1000) * stageW;
    let sy = (pin.normY / 1000) * stageH;
    if (
      state.editor &&
      state.editor.viewport &&
      window.jsdraw &&
      window.jsdraw.Vec2 &&
      Number.isFinite(pin.canvasX) &&
      Number.isFinite(pin.canvasY)
    ) {
      const pt = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(pin.canvasX, pin.canvasY));
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        sx = pt.x;
        sy = pt.y;
      }
    }
    const offscreen = sx < -24 || sy < -24 || sx > stageW + 24 || sy > stageH + 24;
    el.hidden = offscreen;
    if (offscreen) return;
    el.style.left = `${Math.round(sx)}px`;
    el.style.top = `${Math.round(sy)}px`;
    el.classList.toggle('is-flip-top', sy > stageH - 140);
    el.classList.toggle('is-align-left', sx < 130);
    el.classList.toggle('is-align-right', sx > stageW - 130);
  }

  function repositionSpatialPins() {
    if (!els.pinLayer) return;
    state.spatialPins.forEach((pin) => {
      const el = els.pinLayer.querySelector(`[data-pin-id="${pin.id}"]`);
      if (el) positionPinElement(pin, el);
    });
  }

  function renderSpatialPins() {
    if (!els.pinLayer) return;
    els.pinLayer.innerHTML = '';
    state.spatialPins.forEach((pin) => {
      const wrap = document.createElement('div');
      wrap.className = `wb-spot-pin${pin.open ? ' is-open' : ''}`;
      wrap.dataset.pinId = pin.id;

      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'wb-spot-pin-dot';
      dot.setAttribute('aria-label', `伴学画布提示：${pin.note}`);
      dot.addEventListener('click', (evt) => {
        evt.stopPropagation();
        pin.open = !pin.open;
        wrap.classList.toggle('is-open', pin.open);
      });

      const bubble = document.createElement('div');
      bubble.className = 'wb-spot-pin-bubble';
      bubble.addEventListener('click', (evt) => evt.stopPropagation());
      bubble.addEventListener('pointerdown', (evt) => evt.stopPropagation());

      const noteEl = document.createElement('div');
      noteEl.className = 'wb-spot-pin-note';
      renderMathText(noteEl, pin.note);

      const foot = document.createElement('div');
      foot.className = 'wb-spot-pin-foot';
      const tag = document.createElement('span');
      tag.className = 'wb-spot-pin-tag';
      tag.textContent = '伴学标注';

      const actions = document.createElement('div');
      actions.className = 'wb-spot-pin-actions';
      if (pin.tipId) {
        const detailBtn = document.createElement('button');
        detailBtn.type = 'button';
        detailBtn.className = 'wb-spot-pin-btn is-primary';
        detailBtn.textContent = '看详解';
        detailBtn.addEventListener('click', () => {
          toggleCompanionPanel(true);
          const match = state.companionTips.find((t) => t.id === pin.tipId);
          if (match) {
            match.collapsed = false;
            match.dismissed = false;
            renderCompanionFeed();
          }
        });
        actions.appendChild(detailBtn);
      }
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'wb-spot-pin-btn';
      closeBtn.textContent = '知道了';
      closeBtn.addEventListener('click', () => {
        state.spatialPins = state.spatialPins.filter((item) => item.id !== pin.id);
        renderSpatialPins();
      });
      actions.appendChild(closeBtn);
      foot.append(tag, actions);
      bubble.append(noteEl, foot);
      wrap.append(dot, bubble);
      els.pinLayer.appendChild(wrap);
      positionPinElement(pin, wrap);
    });
  }

  function addSpatialPin(pinData, captureInfo, tipId = '') {
    if (!pinData || !pinData.note) return;
    const rawNormX = Math.max(12, Math.min(988, Number(pinData.x) || 500));
    const rawNormY = Math.max(12, Math.min(988, Number(pinData.y) || 350));
    const hasScreen = Boolean(captureInfo && captureInfo.screenW > 0 && captureInfo.screenH > 0);
    let normX = rawNormX;
    let normY = rawNormY;
    let canvasX = NaN;
    let canvasY = NaN;

    if (
      captureInfo &&
      captureInfo.canvasBounds &&
      captureInfo.canvasBounds.width > 0 &&
      captureInfo.canvasBounds.height > 0
    ) {
      canvasX = captureInfo.canvasBounds.minX + (rawNormX / 1000) * captureInfo.canvasBounds.width;
      canvasY = captureInfo.canvasBounds.minY + (rawNormY / 1000) * captureInfo.canvasBounds.height;
      if (captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
        const pt = captureInfo.viewport.canvasToScreen(window.jsdraw.Vec2.of(canvasX, canvasY));
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          normX = Math.max(24, Math.min(976, (pt.x / captureInfo.screenW) * 1000));
          normY = Math.max(24, Math.min(976, (pt.y / captureInfo.screenH) * 1000));
        }
      }
    } else {
      const crop = (captureInfo && captureInfo.crop && captureInfo.crop.w > 0 && captureInfo.crop.h > 0)
        ? captureInfo.crop
        : (hasScreen ? { x: 0, y: 0, w: captureInfo.screenW, h: captureInfo.screenH } : null);
      const sx = crop ? (crop.x + (rawNormX / 1000) * crop.w) : rawNormX;
      const sy = crop ? (crop.y + (rawNormY / 1000) * crop.h) : rawNormY;
      normX = hasScreen ? Math.max(24, Math.min(976, (sx / captureInfo.screenW) * 1000)) : rawNormX;
      normY = hasScreen ? Math.max(24, Math.min(976, (sy / captureInfo.screenH) * 1000)) : rawNormY;
      if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
        const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
        if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
          canvasX = worldPt.x;
          canvasY = worldPt.y;
        }
      }
    }
    const nextPin = {
      id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      normX,
      normY,
      canvasX,
      canvasY,
      note: String(pinData.note).trim(),
      tipId,
      open: false,
    };
    state.spatialPins.push(nextPin);
    if (state.spatialPins.length > 3) {
      state.spatialPins = state.spatialPins.slice(-3);
    }
    renderSpatialPins();
  }

  async function exportCompositedPngDataUrl() {
    if (!state.editor) return '';
    const raw = state.editor.toDataURL('image/png');
    if (!raw) return '';
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, img.naturalWidth || img.width);
          canvas.height = Math.max(1, img.naturalHeight || img.height);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch (_) {
          resolve(raw);
        }
      };
      img.onerror = () => resolve(raw);
      img.src = raw;
    });
  }

  function exportSvgText() {
    if (!state.editor) return '';
    const svgEl = state.editor.toSVG({ minDimension: 600 });
    return svgEl ? svgEl.outerHTML : '';
  }

  async function exportSvgTextAsync() {
    if (!state.editor) return '';
    if (typeof state.editor.toSVGAsync === 'function') {
      try {
        const svgEl = await state.editor.toSVGAsync({ minDimension: 600, pauseAfterCount: 100 });
        return svgEl ? svgEl.outerHTML : '';
      } catch (_) {
        /* fallback to sync toSVG */
      }
    }
    return exportSvgText();
  }

  function serializeBoardSceneJson(editorOverride = null) {
    const editor = editorOverride || state.editor;
    if (!editor?.image || typeof editor.image.getAllElements !== 'function') return null;
    try {
      const elems = editor.image.getAllElements();
      const serialized = [];
      for (let i = 0; i < elems.length; i += 1) {
        const el = elems[i];
        if (!el || typeof el.serialize !== 'function') return null;
        serialized.push(el.serialize());
      }
      const rect = typeof editor.getImportExportRect === 'function' ? editor.getImportExportRect() : null;
      const parametric = {};
      if (state.snappedShapeMap && state.snappedShapeMap.size > 0) {
        state.snappedShapeMap.forEach((entry, el) => {
          const id = el && typeof el.getId === 'function' ? el.getId() : '';
          if (id && entry?.shape) {
            parametric[id] = { shape: entry.shape, strokeConfig: entry.strokeConfig || null };
          }
        });
      }
      return {
        version: 1,
        importExportRect: rect
          ? { x: Number(rect.x) || 0, y: Number(rect.y) || 0, w: Number(rect.w) || 600, h: Number(rect.h) || 600 }
          : null,
        elements: serialized,
        parametric,
      };
    } catch (_) {
      return null;
    }
  }

  // 白板是无限画布。固定导出区会让 js-draw 绘制灰色页框，并裁掉框外笔迹。
  function enableBoardAutoresize(editor) {
    const image = editor.image;
    if (image?.getAutoresizeEnabled?.() === false) {
      editor.dispatchNoAnnounce(image.setAutoresizeEnabled(true), false);
    }
  }

  async function loadBoardSvg(editor, svg) {
    const SVGLoader = window.jsdraw?.SVGLoader;
    if (typeof SVGLoader?.fromString === 'function') {
      const loader = SVGLoader.fromString(svg, { sanitize: true, loadMethod: 'domparser' });
      // 旧 SVG 可能仅有 viewBox。首帧就恢复自动扩展，避免大画板分批加载时闪框。
      await editor.loadFrom({
        start: (add, progress, setBounds) => loader.start(add, progress, (rect, options) =>
          setBounds(rect, { ...options, autoresize: true })),
      });
    } else {
      await editor.loadFromSVG(svg, true);
    }
    enableBoardAutoresize(editor);
  }

  function hydrateEditorFromSceneJson(editor, sceneJson) {
    const jd = window.jsdraw;
    if (!editor?.image || !jd?.AbstractComponent?.deserialize) return false;
    if (!sceneJson || !Array.isArray(sceneJson.elements)) return false;
    try {
      const components = [];
      for (let i = 0; i < sceneJson.elements.length; i += 1) {
        const raw = sceneJson.elements[i];
        if (!raw || (typeof jd.AbstractComponent.isNotDeserializable === 'function' && jd.AbstractComponent.isNotDeserializable(raw))) {
          return false;
        }
        const comp = jd.AbstractComponent.deserialize(raw);
        if (!comp) return false;
        components.push(comp);
        // Reuse the persisted scene on entry. Do not serialize every old stroke
        // again on the first frame of a large board.
        archiveRuntime.loadedVersions.set(comp, raw);
      }
      editor.display?.setDraftMode?.(true);
      try {
        if (components.length > 0) {
          const cmds = components.map((comp) => jd.EditorImage.addComponent(comp, false));
          const batchCmd = cmds.length > 1 && typeof jd.uniteCommands === 'function' ? jd.uniteCommands(cmds) : cmds[0];
          editor.dispatchNoAnnounce(batchCmd, false);
        }
        // 旧快照的 importExportRect 只反映当时的内容范围，不能锁定后续书写区域。
        enableBoardAutoresize(editor);
      } finally {
        editor.display?.setDraftMode?.(false);
      }
      if (sceneJson.parametric && typeof sceneJson.parametric === 'object') {
        const byId = new Map();
        components.forEach((comp) => {
          const id = typeof comp.getId === 'function' ? comp.getId() : '';
          if (id) byId.set(id, comp);
        });
        Object.entries(sceneJson.parametric).forEach(([id, entry]) => {
          const comp = byId.get(id);
          if (comp && entry?.shape) {
            state.snappedShapeMap.set(comp, {
              element: comp,
              shape: entry.shape,
              strokeConfig: entry.strokeConfig || null,
            });
          }
        });
      }
      editor.queueRerender?.();
      return true;
    } catch (_) {
      return false;
    }
  }

  function extractVisibleQuestionMedia(question) {
    if (!question) return [];
    if (window.QBCard && typeof window.QBCard.extractMedia === 'function') {
      return window.QBCard.extractMedia(question);
    }
    const content = question.content || {};
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const sourceImages = Array.isArray(content.question_images) ? content.question_images : [];
    const out = [];
    const seen = new Set();
    const pushItem = (urlRaw, slot, figId, figIndex, label, widthMm = null, isOriginalCrop = false) => {
      const url = String(urlRaw || '').trim();
      const key = `${slot}|${url}`;
      if (!url || seen.has(key)) return;
      seen.add(key);
      out.push({ url, slot, figId, figIndex, label, widthMm, isOriginalCrop });
    };
    figures.forEach((fig, idx) => {
      if (fig && typeof fig === 'object') {
        if (String(fig.position || '').toLowerCase() === 'answer' || fig.missing) return;
      }
      const rawSlot = typeof fig === 'object' && fig ? String(fig.slot || 'stem').trim() : 'stem';
      const slot = /^[A-Ha-h]$/.test(rawSlot) ? rawSlot.toUpperCase() : 'stem';
      const fileName = typeof fig === 'object' && fig ? (fig.file || fig.name || `figure-${idx + 1}.png`) : '';
      const url = typeof fig === 'string'
        ? fig
        : ((fig && fig.url) || (fileName ? `/api/library/${question.id}/figures/${encodeURIComponent(fileName)}` : ''));
      const figId = (fig && typeof fig === 'object' && (fig.id || fig.candidate_key || fig.file || fig.name))
        ? String(fig.id || fig.candidate_key || fig.file || fig.name)
        : `fig-${slot}-${idx}`;
      const widthMm = typeof fig === 'object' && fig && Number(fig.width_mm) > 0 ? Number(fig.width_mm) : null;
      pushItem(url, slot, figId, idx, slot === 'stem' ? `配图 ${idx + 1}` : `选项 ${slot} 配图`, widthMm, false);
    });
    const isSourceImageMode = String(content.body_mode || '').toLowerCase() === 'source_image';
    sourceImages.forEach((img, idx) => {
      if (typeof img === 'object' && img && !img.url && !isSourceImageMode) return;
      const fileName = typeof img === 'object' && img ? (img.file || img.name || `question-${idx + 1}.png`) : '';
      const url = typeof img === 'string'
        ? img
        : ((img && img.url) || (fileName ? `/api/library/${question.id}/question-images/${encodeURIComponent(fileName)}` : ''));
      pushItem(url, 'stem', `src-${idx}`, -1 - idx, `原图 ${idx + 1}`, null, true);
    });
    return out;
  }

  async function fetchAsDataUrl(url) {
    if (!url) return '';
    if (String(url).startsWith('data:')) return url;
    try {
      const resp = await fetch(url);
      if (!resp.ok) return '';
      const blob = await resp.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
    } catch (_) {
      return '';
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function getEmbeddedKatexCss() {
    if (state.embeddedKatexCssPromise) return state.embeddedKatexCssPromise;
    state.embeddedKatexCssPromise = (async () => {
      const CACHE_NAME = 'tiyouju-wb-katex-css-v1';
      const CACHE_KEY = '/__wb_cache__/embedded-katex.css';
      try {
        if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
          const cache = await caches.open(CACHE_NAME);
          const cached = await cache.match(CACHE_KEY);
          if (cached) {
            const txt = await cached.text();
            if (txt && txt.length > 200) return txt;
          }
        }
      } catch (_) {
        /* ignore Cache API unavailable */
      }
      try {
        const resp = await fetch('/vendor/katex/katex.min.css');
        if (!resp.ok) return '';
        const rawCss = await resp.text();
        const urlMatches = [...rawCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/['"]/g, '').trim());
        const woff2Urls = [...new Set(urlMatches.filter((u) => /\.woff2(?:[?#].*)?$/i.test(u)))];
        const fontDataMap = {};
        await Promise.all(
          woff2Urls.map(async (rel) => {
            try {
              const cleanPath = rel.startsWith('/') ? rel : `/vendor/katex/${rel.replace(/^\.\//, '')}`;
              const r = await fetch(cleanPath);
              if (!r.ok) return;
              const buf = await r.arrayBuffer();
              fontDataMap[rel] = `data:font/woff2;base64,${arrayBufferToBase64(buf)}`;
            } catch (_) {
              /* skip missing font subset */
            }
          }),
        );
        // 内联 woff2 字体，并清理未内联的 woff/ttf 相对路径，防止 SVG foreignObject 产生外部资源拦截
        const compiled = rawCss
          .replace(/url\(([^)]+)\)\s*format\(["']?(?:woff|truetype)["']?\)\s*,?\s*/gi, '')
          .replace(/url\(([^)]+)\)/g, (full, inner) => {
            const key = inner.replace(/['"]/g, '').trim();
            return fontDataMap[key] ? `url("${fontDataMap[key]}")` : full;
          });
        try {
          if (compiled && typeof caches !== 'undefined' && typeof caches.open === 'function' && typeof Response !== 'undefined') {
            const cache = await caches.open(CACHE_NAME);
            void cache.put(CACHE_KEY, new Response(compiled, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })).catch(() => {});
          }
        } catch (_) {
          /* ignore cache write failure */
        }
        return compiled;
      } catch (_) {
        return '';
      }
    })();
    return state.embeddedKatexCssPromise;
  }

  async function buildFallbackQuestionCardPng(question, targetCssWidth) {
    const content = (question && question.content) || {};
    const stem = String(content.stem || '').trim();
    const options = content.options && typeof content.options === 'object' ? content.options : {};
    const lines = [];
    const header = [question.number ? `第 ${question.number} 题` : '题目', question.question_type_label || '', question.source_filename || '']
      .filter((s) => s && s !== '其他')
      .join(' · ');
    lines.push(header);
    if (stem) lines.push(stem);
    Object.keys(options).forEach((key) => {
      const val = String(options[key] || '').trim();
      if (val) lines.push(`${key}. ${val}`);
    });

    const width = Math.round(targetCssWidth * 2);
    const padX = 48;
    const padY = 40;
    const lineHeight = 46;
    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    const wrapped = [];
    lines.forEach((rawLine, idx) => {
      mctx.font = idx === 0
        ? '600 26px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '30px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      rawLine.split('\n').forEach((segment) => {
        let cur = '';
        for (const ch of segment) {
          if (mctx.measureText(cur + ch).width > width - padX * 2) {
            wrapped.push({ text: cur, header: idx === 0 });
            cur = ch;
          } else {
            cur += ch;
          }
        }
        wrapped.push({ text: cur, header: idx === 0 });
      });
    });

    const height = Math.max(180, padY * 2 + wrapped.length * lineHeight + 16);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#d6e0db';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
    ctx.fillStyle = '#157a5e';
    ctx.fillRect(0, 0, 8, height);

    let y = padY + 28;
    wrapped.forEach((row) => {
      ctx.font = row.header
        ? '600 26px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '30px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      ctx.fillStyle = row.header ? '#0e5c47' : '#161b22';
      ctx.fillText(row.text, padX, y);
      y += lineHeight;
    });
    return { dataUrl: canvas.toDataURL('image/png'), logicalWidth: targetCssWidth, logicalHeight: height / 2 };
  }

  function extractCardRegionsFromDom(card, cardW, cardH) {
    if (!card || cardW <= 0 || cardH <= 0) return [];
    const baseRect = card.getBoundingClientRect();
    const ox = baseRect.left || 0;
    const oy = baseRect.top || 0;
    const w = Math.max(1, baseRect.width || cardW);
    const h = Math.max(1, baseRect.height || cardH);
    const regions = [];
    const stemEl = card.querySelector('[data-wb-region="stem"]');
    if (stemEl) {
      const r = stemEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        regions.push({
          kind: 'stem',
          rx: (r.left - ox) / w,
          ry: (r.top - oy) / h,
          rw: r.width / w,
          rh: r.height / h,
        });
      }
      // 探测题干内的作答括号（qb-bracket）与填空横线（qb-blank），支持纯本地 0-Token 作答区感知
      let blankIdx = 0;
      stemEl.querySelectorAll('.qb-bracket, .qb-blank').forEach((slotEl) => {
        const sr = slotEl.getBoundingClientRect();
        if (sr.width <= 0 || sr.height <= 0) return;
        blankIdx += 1;
        const isUnderline = slotEl.classList.contains('qb-blank');
        regions.push({
          kind: 'blank',
          index: blankIdx,
          slot_kind: isUnderline ? 'underline' : 'parens',
          label: isUnderline ? '题干横线作答空' : '题干括号作答区',
          rx: (sr.left - ox) / w,
          ry: (sr.top - oy) / h,
          rw: sr.width / w,
          rh: sr.height / h,
        });
      });
      if (blankIdx === 0 && typeof document.createTreeWalker === 'function' && typeof document.createRange === 'function') {
        const walker = document.createTreeWalker(stemEl, NodeFilter.SHOW_TEXT);
        const slotRe = /[（(][\s\u3000]*[)）]|_{2,}|＿{2,}/g;
        let node = walker.nextNode();
        while (node) {
          const parent = node.parentElement;
          if (!parent || !parent.closest('.katex')) {
            const text = String(node.nodeValue || '');
            let m = slotRe.exec(text);
            while (m) {
              try {
                const rng = document.createRange();
                rng.setStart(node, m.index);
                rng.setEnd(node, m.index + m[0].length);
                const sr = rng.getBoundingClientRect();
                if (sr.width > 0 && sr.height > 0) {
                  blankIdx += 1;
                  const isUnderline = /^[_＿]/.test(m[0]);
                  regions.push({
                    kind: 'blank',
                    index: blankIdx,
                    slot_kind: isUnderline ? 'underline' : 'parens',
                    label: isUnderline ? '题干横线作答空' : '题干括号作答区',
                    rx: (sr.left - ox) / w,
                    ry: (sr.top - oy) / h,
                    rw: sr.width / w,
                    rh: sr.height / h,
                  });
                }
              } catch (_) {
                /* ignore range error */
              }
              m = slotRe.exec(text);
            }
            slotRe.lastIndex = 0;
          }
          node = walker.nextNode();
        }
      }
    }
    card.querySelectorAll('[data-wb-option-key]').forEach((optEl) => {
      const key = String(optEl.dataset.wbOptionKey || '').trim();
      if (!key) return;
      const r = optEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      regions.push({
        kind: 'option',
        key,
        text: String(optEl.dataset.wbOptionText || '').trim().slice(0, 60),
        rx: (r.left - ox) / w,
        ry: (r.top - oy) / h,
        rw: r.width / w,
        rh: r.height / h,
      });
    });
    card.querySelectorAll('[data-wb-figure-idx]').forEach((figEl) => {
      if (figEl.tagName === 'IMG' && figEl.closest('figure[data-wb-figure-idx]')) return;
      const idx = Number(figEl.dataset.wbFigureIdx || 0);
      const r = figEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      regions.push({
        kind: 'figure',
        index: idx,
        figId: String(figEl.dataset.wbFigId || ''),
        slot: String(figEl.dataset.wbFigSlot || figEl.dataset.figSlot || 'stem'),
        widthMm: Number(figEl.dataset.widthMm || 0) || null,
        isAnchor: Boolean(figEl.dataset.wbFigAnchor),
        rx: (r.left - ox) / w,
        ry: (r.top - oy) / h,
        rw: r.width / w,
        rh: r.height / h,
      });
    });
    return regions;
  }

  function isImageOnlyQuestion(question, mediaListOverride = null) {
    if (!question) return false;
    const content = question.content || {};
    const rawStem = String(content.stem || '').trim();
    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    const media = Array.isArray(mediaListOverride) ? mediaListOverride : extractVisibleQuestionMedia(question);
    return !rawStem && optKeys.length === 0 && media.length > 0;
  }

  function computeFigureDisplayDimensions(naturalW, naturalH, targetW, maxH) {
    const nw = Number(naturalW) || 0;
    const nh = Number(naturalH) || 0;
    const tw = Math.max(80, Number(targetW) || CARD_FIGURE_WIDTH_DEFAULT);
    const mh = Math.max(80, Number(maxH) || Math.round(tw * 1.25));
    if (nw <= 0 || nh <= 0) {
      return { width: Math.round(tw), height: Math.round(Math.min(mh, tw * 0.68)) };
    }
    const aspect = nw / nh;
    let w = tw;
    let h = w / aspect;
    if (h > mh) {
      h = mh;
      w = h * aspect;
    }
    return {
      width: Math.max(40, Math.round(w)),
      height: Math.max(40, Math.round(h)),
    };
  }

  function computeQuestionCardLayout(
    stageW,
    { hasDiagrams = false, isImageOnly = false, figureWidthPref = 0, forceLayoutMode = null } = {},
  ) {
    const sw = Math.max(360, Number(stageW) || 1000);
    const minCardW = Math.min(460, Math.max(280, sw - 48));
    if (!hasDiagrams) {
      const cardWidth = Math.round(Math.max(minCardW, Math.min(700, sw - 88)));
      return { cardWidth, figureWidth: 0, layoutMode: 'row', isImageOnly: false };
    }
    if (isImageOnly) {
      const maxCardW = Math.max(minCardW, Math.min(CARD_IMAGE_ONLY_WIDTH_MAX + 44, sw - 48));
      const maxFigW = Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, maxCardW - 44);
      const rawPref = Number(figureWidthPref);
      const defaultFigW = Math.min(CARD_IMAGE_ONLY_WIDTH_DEFAULT, maxFigW);
      const figureWidth = Math.round(
        Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, Math.min(maxFigW, rawPref > 0 ? rawPref : defaultFigW)),
      );
      const cardWidth = Math.round(Math.max(minCardW, Math.min(maxCardW, Math.max(540, figureWidth + 44))));
      return {
        cardWidth,
        figureWidth: Math.min(figureWidth, Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, cardWidth - 44)),
        layoutMode: 'column',
        isImageOnly: true,
      };
    }
    const maxStageCardW = Math.max(minCardW, Math.min(920, sw - 64));
    const maxFigW = Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(CARD_FIGURE_WIDTH_MAX, maxStageCardW - 44));
    const rawPref = Number(figureWidthPref);
    const figureWidth = Math.round(
      Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(maxFigW, rawPref > 0 ? rawPref : CARD_FIGURE_WIDTH_DEFAULT)),
    );
    const desiredRowCardW = Math.max(minCardW, Math.min(Math.max(760, figureWidth + 452), maxStageCardW));
    const remainingTextW = desiredRowCardW - 32 - 16 - (figureWidth + 12);
    const canUseRow = figureWidth <= CARD_FIGURE_ROW_MAX && remainingTextW >= 290;
    const useRow = forceLayoutMode === 'row' ? remainingTextW >= 220 : (forceLayoutMode === 'column' ? false : canUseRow);
    if (useRow) {
      return {
        cardWidth: Math.round(desiredRowCardW),
        figureWidth,
        layoutMode: 'row',
        isImageOnly: false,
      };
    }
    const colCardW = Math.round(Math.max(minCardW, Math.min(Math.max(760, figureWidth + 52), maxStageCardW)));
    const clampedFigW = Math.round(Math.min(figureWidth, Math.max(CARD_FIGURE_WIDTH_MIN, colCardW - 44)));
    return {
      cardWidth: colCardW,
      figureWidth: clampedFigW,
      layoutMode: 'column',
      isImageOnly: false,
    };
  }

  function loadImageDimensions(src, timeoutMs = 450) {
    if (!src) return Promise.resolve({ width: 0, height: 0 });
    return new Promise((resolve) => {
      let settled = false;
      const done = (w, h) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ width: Number(w) || 0, height: Number(h) || 0 });
      };
      const timer = setTimeout(() => done(0, 0), timeoutMs);
      const img = new Image();
      img.onload = () => done(img.naturalWidth || img.width, img.naturalHeight || img.height);
      img.onerror = () => done(0, 0);
      img.src = src;
    });
  }

  function buildQuestionCardDomTree(question, maxCssWidth, validMedia, options = {}) {
    if (window.QBCard && typeof window.QBCard.buildDom === 'function') {
      return window.QBCard.buildDom(question, {
        widthPx: maxCssWidth,
        media: validMedia,
        layoutMode: options.layoutMode,
        figureWidth: options.figureWidth,
        independentFigures: Boolean(options.independentFigures),
        optionLayout: options.optionLayout || 'auto',
        xhtml: true,
        renderMath: renderMathText,
      });
    }
    const content = (question && question.content) || {};
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${maxCssWidth}px;pointer-events:none;z-index:-1;`;
    const card = document.createElement('div');
    card.className = 'qb-card qb-question';
    card.textContent = String(content.stem || '题目');
    host.appendChild(card);
    return { host, card, independentFigures: false, isSourceImageMode: false };
  }

  async function ensureQuestionCardRegions({ force = false } = {}) {
    const q = state.board && state.board.question;
    if (!q) return [];
    const cardEl = findLiveQuestionCardElement();
    const labelMeta = cardEl && typeof cardEl.getAltText === 'function'
      ? parseQuestionCardLabel(cardEl.getAltText())
      : { isCard: false, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const mediaList = extractVisibleQuestionMedia(q);
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const isLegacyCard = Boolean(cardEl && !labelMeta.isCard);
    let targetWidth;
    let figureWidth;
    let layoutMode;
    if (labelMeta.isCard && labelMeta.cardWidth) {
      targetWidth = labelMeta.cardWidth;
      figureWidth = Number(labelMeta.figureWidth) || 0;
      layoutMode = labelMeta.layoutMode || (isImageOnly ? 'column' : 'row');
    } else if (isLegacyCard) {
      const legacyMaxCap = mediaList.length > 0 ? 760 : 700;
      const imgNatW = Number(cardEl?.image?.image?.width || 0);
      targetWidth = imgNatW >= 400 ? Math.round(imgNatW / 2) : Math.max(460, Math.min(legacyMaxCap, stageW - 88));
      figureWidth = mediaList.length > 0 ? 192 : 0;
      layoutMode = isImageOnly ? 'column' : 'row';
    } else {
      const layout = computeQuestionCardLayout(stageW, {
        hasDiagrams: mediaList.length > 0,
        isImageOnly,
        figureWidthPref: state.cardFigureWidth,
      });
      targetWidth = layout.cardWidth;
      figureWidth = layout.figureWidth;
      layoutMode = layout.layoutMode;
    }

    const qid = `${String(q.id || '')}|${targetWidth}|${figureWidth}|${layoutMode}|${isLegacyCard ? '1' : '0'}`;
    if (!force && state.questionCardRegions.length > 0 && state.questionCardRegionsQuestionId === qid) {
      return state.questionCardRegions;
    }
    const placeholders = await Promise.all(
      mediaList.map(async (m) => {
        const dims = await loadImageDimensions(m.url, 400);
        return { ...m, dataUrl: '', naturalWidth: dims.width, naturalHeight: dims.height };
      }),
    );
    const { host, card } = buildQuestionCardDomTree(q, targetWidth, placeholders, {
      figureWidth,
      layoutMode,
      legacy: isLegacyCard,
    });
    document.body.appendChild(host);
    try {
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height));
      state.questionCardRegions = extractCardRegionsFromDom(card, targetWidth, cardH);
      state.questionCardRegionsQuestionId = qid;
      state.activeCardLayout = { cardWidth: targetWidth, figureWidth, layoutMode, isImageOnly, legacy: isLegacyCard };
      if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
      if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
      return state.questionCardRegions;
    } finally {
      host.remove();
    }
  }

  async function renderQuestionCardImage(question, maxCssWidth = 680, options = {}) {
    const mediaList = extractVisibleQuestionMedia(question);
    const embeddedMedia = await Promise.all(
      mediaList.map(async (m) => {
        const dataUrl = await fetchAsDataUrl(m.url);
        const dims = dataUrl ? await loadImageDimensions(dataUrl, 800) : { width: 0, height: 0 };
        return {
          ...m,
          dataUrl,
          naturalWidth: dims.width,
          naturalHeight: dims.height,
        };
      }),
    );
    const validMedia = embeddedMedia.filter((m) => Boolean(m.dataUrl));
    const built = buildQuestionCardDomTree(question, maxCssWidth, validMedia, options);
    const { host, card } = built;
    document.body.appendChild(host);

    try {
      const hasMath = Boolean(card.querySelector('.katex'));
      const [katexCss, cardCss] = await Promise.all([
        hasMath ? getEmbeddedKatexCss() : Promise.resolve(''),
        window.QBCard && typeof window.QBCard.getCardCssText === 'function'
          ? window.QBCard.getCardCssText()
          : Promise.resolve(''),
        // 等待内嵌图片尺寸稳定后再读取精确高度
        Promise.all(
          [...card.querySelectorAll('img')].map((imgEl) => (
            imgEl.complete ? Promise.resolve() : new Promise((res) => { imgEl.onload = res; imgEl.onerror = res; })
          )),
        ),
      ]);
      const cardW = maxCssWidth;
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height));
      const regions = extractCardRegionsFromDom(card, cardW, cardH);
      const figureAnchors = built.independentFigures
        ? regions
            .filter((r) => r.kind === 'figure' && r.isAnchor)
            .map((r) => {
              const mediaItem = validMedia[r.index] || validMedia.find((m) => m.figId === r.figId) || null;
              return mediaItem ? { ...r, media: mediaItem } : null;
            })
            .filter(Boolean)
        : [];
      const serializer = new XMLSerializer();
      const cardXhtml = serializer.serializeToString(card);
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW}" height="${cardH}" viewBox="0 0 ${cardW} ${cardH}">
        <foreignObject width="100%" height="100%">
          <div xmlns="http://www.w3.org/1999/xhtml" style="margin:0;padding:0;">
            <style>${katexCss}\n${cardCss}\n${QB_TYPESET_CARD_CSS}</style>
            ${cardXhtml}
          </div>
        </foreignObject>
      </svg>`;
      const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
      const rasterImg = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('SVG foreignObject rasterize error'));
        el.src = svgUrl;
      });
      const dpr = Math.min(3, Math.max(2, Math.ceil(Number(window.devicePixelRatio) || 1)));
      const outCanvas = document.createElement('canvas');
      outCanvas.width = cardW * dpr;
      outCanvas.height = cardH * dpr;
      const outCtx = outCanvas.getContext('2d');
      outCtx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in outCtx) outCtx.imageSmoothingQuality = 'high';
      outCtx.scale(dpr, dpr);
      outCtx.drawImage(rasterImg, 0, 0, cardW, cardH);
      return {
        dataUrl: outCanvas.toDataURL('image/png'),
        logicalWidth: cardW,
        logicalHeight: cardH,
        regions,
        figureAnchors,
        independentFigures: Boolean(built.independentFigures),
      };
    } catch (_) {
      const fb = await buildFallbackQuestionCardPng(question, maxCssWidth);
      return { ...fb, regions: [], figureAnchors: [], independentFigures: false };
    } finally {
      host.remove();
    }
  }

  async function insertImageUrlOntoCanvas(url, label = '插入题目配图', options = {}) {
    if (!state.editor || !window.jsdraw) return null;
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片加载失败'));
        el.src = url;
      });
      const cleanLabel = String(label || '白板图片').trim() || '白板图片';
      img.setAttribute('alt', cleanLabel);
      img.setAttribute('aria-label', cleanLabel);

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
      const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 700) : 700;
      const vpScale = typeof vp.getScaleFactor === 'function' ? Math.max(0.05, vp.getScaleFactor() || 1) : 1;
      const natW = Math.max(1, img.naturalWidth || img.width);
      const natH = Math.max(1, img.naturalHeight || img.height);

      let desiredScreenW = Number(options.targetScreenWidth) || 0;
      if (desiredScreenW <= 0) {
        const minComfortW = Math.min(420, Math.max(280, stageW * 0.42));
        const maxComfortW = Math.min(680, Math.max(360, stageW * 0.62));
        desiredScreenW = natW < 320 ? minComfortW : Math.min(maxComfortW, Math.max(minComfortW, natW));
      }
      const maxScreenH = Math.max(220, stageH * 0.62);
      let imgScaleScreen = desiredScreenW / natW;
      if (natH * imgScaleScreen > maxScreenH) {
        imgScaleScreen = maxScreenH / natH;
      }
      const canvasScale = Math.max(0.05, imgScaleScreen / vpScale);
      const dispWCanvas = natW * canvasScale;
      const dispHCanvas = natH * canvasScale;

      let topLeftCanvas;
      const cardBox = options.belowCard ? resolveQuestionCardBox() : null;
      if (cardBox) {
        const cx = cardBox.x + cardBox.w / 2;
        topLeftCanvas = jd.Vec2.of(cx - dispWCanvas / 2, cardBox.y + cardBox.h + 24);
      } else {
        const vis = vp.visibleRect;
        if (vis && Number.isFinite(vis.x) && Number.isFinite(vis.y)) {
          topLeftCanvas = jd.Vec2.of(
            vis.x + (vis.w - dispWCanvas) / 2,
            vis.y + Math.max(72 / vpScale, (vis.h - dispHCanvas) / 2),
          );
        } else {
          const centerScreen = jd.Vec2.of((stageW - dispWCanvas * vpScale) / 2, Math.max(88, (stageH - dispHCanvas * vpScale) / 2));
          topLeftCanvas = vp.screenToCanvas(centerScreen);
        }
      }

      const transform = jd.Mat33.translation(topLeftCanvas).rightMul(jd.Mat33.scaling2D(canvasScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      state.suppressStrokeTelemetry = true;
      try {
        state.editor.dispatch(jd.EditorImage.addComponent(comp, false));
      } finally {
        state.suppressStrokeTelemetry = false;
      }
      if (typeof selectCanvasImage === 'function') {
        selectCanvasImage(comp, { showPill: true, subtle: false, armedMove: false });
      }
      showToast('已贴入白板，拖四角可自由缩放，右键可拖动位置，直接落笔可画辅助线', 'success', 3200);
      return comp;
    } catch (err) {
      showToast(err.message || '图片贴入白板失败', 'error');
      return null;
    }
  }

  function resolveBoardFocusBox(cardBox, elementBoxes, stageW, stageH = 700) {
    const validCard =
      cardBox && Number.isFinite(cardBox.x) && Number.isFinite(cardBox.y) && cardBox.w > 0 && cardBox.h > 0
        ? cardBox
        : null;
    const boxes = Array.isArray(elementBoxes)
      ? elementBoxes.filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0)
      : [];
    if (boxes.length === 0) return validCard;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    boxes.forEach((b) => {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + Math.max(1, b.w));
      maxY = Math.max(maxY, b.y + Math.max(1, b.h));
    });
    const unionBox = {
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY),
    };
    if (!validCard) return unionBox;
    const sw = Math.max(320, Number(stageW) || 1000);
    const sh = Math.max(240, Number(stageH) || 700);
    // 若板面主笔迹紧贴题卡四周且总宽能被当前可用舞台容纳，连同题卡和周围笔迹一起居中展示；否则以题卡本身为居中锚点
    if (unionBox.w <= Math.max(validCard.w + 180, sw - 64) && unionBox.h <= sh * 1.45) {
      return {
        x: unionBox.x,
        y: Math.min(unionBox.y, validCard.y),
        w: unionBox.w,
        h: Math.max(validCard.h, unionBox.h),
      };
    }
    return validCard;
  }

  function computeStageCenteredViewportSpec(
    focusBox,
    currentView,
    stageSize,
    { mode = 'reflow', prevStageWidth = 0 } = {},
  ) {
    if (!focusBox || !Number.isFinite(focusBox.x) || !Number.isFinite(focusBox.y) || focusBox.w <= 0 || focusBox.h <= 0) {
      return null;
    }
    const stageW = Math.max(320, Number(stageSize?.width) || 1000);
    const stageH = Math.max(240, Number(stageSize?.height) || 700);
    const padX = stageW < 760 ? 18 : 32;
    const topClearance = 64;
    const rawFitScale = Math.min(1, Math.max(0.42, (stageW - padX * 2) / Math.max(1, focusBox.w)));
    const fitScale = rawFitScale >= 0.96 && focusBox.w <= stageW - 24 ? 1 : rawFitScale;

    const curScale = Number.isFinite(Number(currentView?.scale)) && Number(currentView.scale) > 0 ? Number(currentView.scale) : 1;
    const curTx = Number.isFinite(Number(currentView?.tx)) ? Number(currentView.tx) : 0;
    const curTy = Number.isFinite(Number(currentView?.ty)) ? Number(currentView.ty) : 0;
    const wasAutoScaled = Boolean(currentView?.wasAutoScaled);

    if (mode === 'initial') {
      const targetScale = fitScale;
      const desiredLeft = Math.round((stageW - focusBox.w * targetScale) / 2);
      const tx = Math.round(desiredLeft - focusBox.x * targetScale);
      const normalTopBand = Math.abs(targetScale - 1) < 0.01 && focusBox.y >= 56 && focusBox.y <= Math.max(120, stageH * 0.22);
      const ty = normalTopBand ? 0 : Math.round(topClearance - focusBox.y * targetScale);
      return { scale: targetScale, tx, ty, isAutoFit: targetScale < 0.995 };
    }

    const prevW = Number(prevStageWidth) > 0 ? Number(prevStageWidth) : stageW;
    const curLeft = curScale * focusBox.x + curTx;
    const curRight = curLeft + focusBox.w * curScale;
    const curTop = curScale * focusBox.y + curTy;
    const curBottom = curTop + focusBox.h * curScale;
    // 若用户已经把画布手动平移到远离题卡的位置，不强行拉回视野
    if (curRight < -48 || curLeft > prevW + 48 || curBottom < -140 || curTop > stageH + 140) {
      return null;
    }

    const isDefaultOrAutoZoom = wasAutoScaled || Math.abs(curScale - 1) <= 0.08;
    const targetScale = isDefaultOrAutoZoom ? fitScale : Math.min(curScale, fitScale);
    let tx;
    if (isDefaultOrAutoZoom || curScale > fitScale) {
      const desiredLeft = Math.round((stageW - focusBox.w * targetScale) / 2);
      tx = Math.round(desiredLeft - focusBox.x * targetScale);
    } else {
      const shiftedLeft = curLeft + (stageW - prevW) / 2;
      const maxLeft = Math.max(padX, stageW - padX - focusBox.w * targetScale);
      const clampedLeft = Math.max(padX, Math.min(maxLeft, shiftedLeft));
      tx = Math.round(clampedLeft - focusBox.x * targetScale);
    }
    const keepTop =
      Math.abs(targetScale - curScale) > 0.01 && curTop >= 48 && curTop <= 88
        ? topClearance
        : Math.round(curTop);
    const ty = Math.round(keepTop - focusBox.y * targetScale);
    return { scale: targetScale, tx, ty, isAutoFit: targetScale < 0.995 };
  }

  function readCurrentViewportState(vp) {
    if (!vp || !window.jsdraw?.Vec2) return { scale: 1, tx: 0, ty: 0 };
    const scale = typeof vp.getScaleFactor === 'function' ? Number(vp.getScaleFactor() || 1) : 1;
    const origin = vp.canvasToScreen(window.jsdraw.Vec2.of(0, 0));
    return {
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
      tx: origin && Number.isFinite(origin.x) ? origin.x : 0,
      ty: origin && Number.isFinite(origin.y) ? origin.y : 0,
    };
  }

  function applyViewportSpec(spec) {
    const editor = state.editor;
    if (!spec || !editor?.viewport || !window.jsdraw?.Mat33 || !window.jsdraw?.Vec2) return false;
    const jd = window.jsdraw;
    const cur = readCurrentViewportState(editor.viewport);
    if (
      Math.abs(cur.scale - spec.scale) < 0.002 &&
      Math.abs(cur.tx - spec.tx) < 1.5 &&
      Math.abs(cur.ty - spec.ty) < 1.5
    ) {
      return false;
    }
    const matrix = jd.Mat33.translation(jd.Vec2.of(spec.tx, spec.ty)).rightMul(jd.Mat33.scaling2D(spec.scale));
    editor.viewport.resetTransform(matrix);
    if (typeof editor.queueRerender === 'function') editor.queueRerender();
    state.lastAutoScale = spec.scale;
    return true;
  }

  function reframeBoardForStage({ mode = 'reflow', prevStageWidth = 0 } = {}) {
    const editor = state.editor;
    if (!editor?.image || !editor?.viewport) return false;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 700) : 700;
    const elements = typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : [];
    if (elements.length === 0) return false;

    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    const boxes = elements
      .map((el) => (el && typeof el.getBBox === 'function' ? el.getBBox() : null))
      .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0);

    const focusBox = resolveBoardFocusBox(cardBox, boxes, stageW, stageH);
    if (!focusBox) return false;

    if (mode === 'initial') {
      const unionMinX = Math.min(...boxes.map((b) => b.x));
      const unionMinY = Math.min(...boxes.map((b) => b.y));
      const unionMaxX = Math.max(...boxes.map((b) => b.x + Math.max(1, b.w)));
      const unionMaxY = Math.max(...boxes.map((b) => b.y + Math.max(1, b.h)));
      const refW = prevStageWidth > 0 ? prevStageWidth : stageW;
      const withinInitialRegion =
        unionMaxX > -100 && unionMinX < Math.max(refW, 1400) * 1.4 && unionMaxY > -100 && unionMinY < stageH * 2;
      if (!withinInitialRegion && !cardBox) {
        return false;
      }
    }

    const cur = readCurrentViewportState(editor.viewport);
    const wasAutoScaled = Math.abs(cur.scale - (state.lastAutoScale || 1)) < 0.015;
    const spec = computeStageCenteredViewportSpec(
      focusBox,
      { ...cur, wasAutoScaled },
      { width: stageW, height: stageH },
      { mode, prevStageWidth: prevStageWidth || state.lastStageWidth || stageW },
    );
    if (!spec) return false;
    state.lastStageWidth = stageW;
    return applyViewportSpec(spec);
  }

  async function placeQuestionCardOnCanvas({ auto = false, figureWidthOverride = null } = {}) {
    const q = state.board && state.board.question;
    if (!q || !state.editor || !window.jsdraw) return false;
    const token = state.autoPlaceToken;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const mediaList = extractVisibleQuestionMedia(q);
    const hasDiagrams = mediaList.length > 0;
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const prefFigW = Number(figureWidthOverride) > 0
      ? Number(figureWidthOverride)
      : (isImageOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : state.cardFigureWidth);
    const layout = computeQuestionCardLayout(stageW, {
      hasDiagrams,
      isImageOnly,
      figureWidthPref: prefFigW,
    });

    try {
      const isSourceImage = String(q.content?.body_mode || '').toLowerCase() === 'source_image' || isImageOnly;
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        layoutMode: layout.layoutMode,
        independentFigures: !isSourceImage && mediaList.length > 0,
      });
      if (!rendered || !rendered.dataUrl) return false;
      if (auto && (token !== state.autoPlaceToken || !state.editor || state.editor.image.getAllElements().length > 0)) {
        return false;
      }

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡图像装载失败'));
        el.src = rendered.dataUrl;
      });
      if (auto && (token !== state.autoPlaceToken || !state.editor || state.editor.image.getAllElements().length > 0)) {
        return false;
      }

      img.setAttribute('aria-label', formatQuestionCardLabel(layout));
      img.setAttribute('alt', formatQuestionCardLabel(layout));

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      // #70 Part 3: 异步渲染题卡期间右侧伴学侧栏可能刚展开，重新读取实时舞台宽度以确保严格居中
      const liveStageW = els.canvasStage ? (els.canvasStage.clientWidth || stageW) : stageW;
      const leftScreen = Math.max(24, Math.round((liveStageW - rendered.logicalWidth) / 2));
      const topScreen = 64;
      const worldTopLeft = vp.screenToCanvas(jd.Vec2.of(leftScreen, topScreen));
      const vpScale = typeof vp.getScaleFactor === 'function' ? (vp.getScaleFactor() || 1) : 1;
      const imgScale = rendered.logicalWidth / (Math.max(1, img.naturalWidth || img.width) * vpScale);
      const transform = jd.Mat33.translation(worldTopLeft).rightMul(jd.Mat33.scaling2D(imgScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      const cardWorldW = rendered.logicalWidth / vpScale;
      const cardWorldH = rendered.logicalHeight / vpScale;
      const addCommands = [state.editor.image.addElement(comp)];

      // #97: 非整页裁片题卡的题干图与选项图全部升格为独立 js-draw ImageComponent，落位在对应锚点上
      if (rendered.independentFigures && Array.isArray(rendered.figureAnchors) && rendered.figureAnchors.length > 0) {
        const figComps = await Promise.all(
          rendered.figureAnchors.map(async (anchor) => {
            const media = anchor.media;
            if (!media || !media.dataUrl) return null;
            try {
              const figImg = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error('配图加载失败'));
                el.src = media.dataUrl;
              });
              const figLabel = formatQuestionFigureLabel({
                figId: media.figId,
                slot: media.slot,
                figIndex: media.figIndex,
                widthMm: anchor.widthMm || media.widthMm || (window.QBCard ? window.QBCard.pxToMm(anchor.rw * rendered.logicalWidth) : 40),
                ax: anchor.rx,
                ay: anchor.ry,
              });
              figImg.setAttribute('aria-label', figLabel);
              figImg.setAttribute('alt', figLabel);
              const figWorldX = worldTopLeft.x + anchor.rx * cardWorldW;
              const figWorldY = worldTopLeft.y + anchor.ry * cardWorldH;
              const figWorldW = Math.max(12 / vpScale, anchor.rw * cardWorldW);
              const figScale = figWorldW / Math.max(1, figImg.naturalWidth || figImg.width);
              const figTransform = jd.Mat33.translation(jd.Vec2.of(figWorldX, figWorldY)).rightMul(jd.Mat33.scaling2D(figScale));
              return await jd.ImageComponent.fromImage(figImg, figTransform);
            } catch (_) {
              return null;
            }
          }),
        );
        figComps.filter(Boolean).forEach((figComp) => {
          addCommands.push(state.editor.image.addElement(figComp));
        });
      }

      const addCmd = addCommands.length > 1 ? jd.uniteCommands(addCommands) : addCommands[0];
      state.questionCardElement = comp;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0`;
      state.activeCardLayout = { ...layout, legacy: false };
      state.lastStageWidth = liveStageW;
      state.lastAutoScale = vpScale;

      if (auto) {
        state.suppressCommandEvents = true;
        try {
          state.editor.dispatchNoAnnounce(addCmd, false);
        } finally {
          state.suppressCommandEvents = false;
        }
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
        if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
        // 延迟 500ms 静默落盘初始题卡，避免刚打开/重开白板瞬间做 2x PNG 合成阻塞主线程导致卡顿
        clearTimeout(state.autoPlaceSaveTimer);
        const expectedBoardId = state.board?.id || '';
        state.autoPlaceSaveTimer = setTimeout(() => {
          state.autoPlaceSaveTimer = null;
          if (!state.board || state.board.id !== expectedBoardId || state.autoPlaceToken !== token) return;
          void saveCurrentBoard({ silent: true, markQuestionPlaced: true });
        }, 500);
      } else {
        state.suppressStrokeTelemetry = true;
        try {
          state.editor.dispatch(addCmd);
        } finally {
          state.suppressStrokeTelemetry = false;
        }
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
        if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
        showToast('已将题卡贴入当前视野顶部，可用钢笔批注或拖动配图右下角调大小', 'success');
      }
      return true;
    } catch (err) {
      if (!auto) showToast(err.message || '题卡贴入白板失败', 'error');
      return false;
    }
  }

  async function resizeQuestionCardFigure(targetFigureWidth, { persist = true, silent = false } = {}) {
    const q = state.board && state.board.question;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!q || !editor?.image || !editor?.viewport || !jd) return false;
    const mediaList = extractVisibleQuestionMedia(q);
    if (mediaList.length === 0) return false;
    const oldCard = findLiveQuestionCardElement();
    if (!oldCard) {
      return placeQuestionCardOnCanvas({ auto: false, figureWidthOverride: targetFigureWidth });
    }
    if (state.cardResizing) {
      state.pendingCardFigureWidth = { targetFigureWidth, persist, silent };
      return false;
    }

    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const layout = computeQuestionCardLayout(stageW, {
      hasDiagrams: true,
      isImageOnly,
      figureWidthPref: targetFigureWidth,
    });
    const oldMeta = typeof oldCard.getAltText === 'function' ? parseQuestionCardLabel(oldCard.getAltText()) : { isCard: false };
    if (
      oldMeta.isCard &&
      Number(oldMeta.figureWidth) === layout.figureWidth &&
      Number(oldMeta.cardWidth) === layout.cardWidth &&
      oldMeta.layoutMode === layout.layoutMode
    ) {
      if (!silent) showToast(`当前配图已是 ${layout.figureWidth}px`, 'info', 1400);
      return true;
    }

    const oldBox = safeElementBBox(oldCard);
    if (!oldBox || oldBox.w <= 0 || oldBox.h <= 0) return false;
    const oldNatW = Number(oldCard?.image?.image?.width || 0);
    const oldLogicalW = oldMeta.cardWidth || (oldNatW >= 400 ? oldNatW / 2 : oldBox.w);
    const canvasPerCss = Math.max(0.25, Math.min(4, oldBox.w / Math.max(1, oldLogicalW)));
    const oldZ = typeof oldCard.getZIndex === 'function' ? oldCard.getZIndex() : 0;

    state.cardResizing = true;
    try {
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        layoutMode: layout.layoutMode,
      });
      if (!rendered || !rendered.dataUrl) return false;
      const liveElems = editor.image.getAllElements?.() || [];
      if (!liveElems.includes(oldCard)) return false;

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡图像重绘失败'));
        el.src = rendered.dataUrl;
      });
      const cardLabel = formatQuestionCardLabel(layout);
      img.setAttribute('aria-label', cardLabel);
      img.setAttribute('alt', cardLabel);

      const newCanvasW = rendered.logicalWidth * canvasPerCss;
      const imgScale = newCanvasW / Math.max(1, img.naturalWidth || img.width);
      const transform = jd.Mat33.translation(jd.Vec2.of(oldBox.x, oldBox.y)).rightMul(jd.Mat33.scaling2D(imgScale));
      const newComp = await jd.ImageComponent.fromImage(img, transform);
      const cmds = [
        new jd.Erase([oldCard]),
        jd.EditorImage.addComponent(newComp, false),
      ];
      if (typeof newComp.setZIndex === 'function') {
        cmds.push(newComp.setZIndex(oldZ));
      } else {
        newComp.zIndex = oldZ;
      }

      state.questionCardElement = newComp;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0`;
      state.activeCardLayout = { ...layout, legacy: false };
      if (!isImageOnly && persist) {
        state.cardFigureWidth = layout.figureWidth;
        writePref(STORAGE_KEYS.cardFigureWidth, layout.figureWidth);
      }

      state.suppressStrokeTelemetry = true;
      try {
        editor.dispatch(jd.uniteCommands(cmds));
      } finally {
        state.suppressStrokeTelemetry = false;
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncCardFigureOverlay();
      syncPopoverFigureSizeUI();
      if (!silent) {
        const modeHint = !isImageOnly && layout.layoutMode === 'column' ? ' · 下方大图模式' : '';
        showToast(`配图已调整为 ${layout.figureWidth}px${modeHint}（Ctrl+Z 可还原）`, 'info', 1800);
      }
      return true;
    } catch (err) {
      if (!silent) showToast(err.message || '调整题卡配图大小失败', 'error');
      return false;
    } finally {
      state.cardResizing = false;
      const queued = state.pendingCardFigureWidth;
      if (queued) {
        state.pendingCardFigureWidth = null;
        void resizeQuestionCardFigure(queued.targetFigureWidth, {
          persist: queued.persist,
          silent: queued.silent,
        });
      }
    }
  }

  // ------------------------- 照片 / 配图自由缩放与拖动交互 -------------------------

  function computeCornerResizeTransformSpec(origBBox, handle, pointerCanvas, { minDim = 36, maxDim = 3600 } = {}) {
    if (!origBBox || origBBox.w <= 0 || origBBox.h <= 0 || !pointerCanvas) return null;
    const h = String(handle || 'se');
    const signX = h === 'se' || h === 'ne' ? 1 : -1;
    const signY = h === 'se' || h === 'sw' ? 1 : -1;
    const anchor = {
      x: signX > 0 ? origBBox.x : origBBox.x + origBBox.w,
      y: signY > 0 ? origBBox.y : origBBox.y + origBBox.h,
    };
    const rawW = (Number(pointerCanvas.x) - anchor.x) * signX;
    const rawH = (Number(pointerCanvas.y) - anchor.y) * signY;
    const sx = rawW / Math.max(1, origBBox.w);
    const sy = rawH / Math.max(1, origBBox.h);
    let factor = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
    if (!Number.isFinite(factor)) factor = 1;
    const minSide = Math.max(1, Math.min(origBBox.w, origBBox.h));
    const maxSide = Math.max(1, Math.max(origBBox.w, origBBox.h));
    const minFactor = Math.max(0.08, minDim / minSide);
    const maxFactor = Math.min(12, maxDim / maxSide);
    factor = Math.max(minFactor, Math.min(maxFactor, factor));
    const nextW = origBBox.w * factor;
    const nextH = origBBox.h * factor;
    return {
      anchor,
      factor,
      nextBox: {
        x: signX > 0 ? anchor.x : anchor.x - nextW,
        y: signY > 0 ? anchor.y : anchor.y - nextH,
        w: nextW,
        h: nextH,
      },
    };
  }

  function getRenderAreaStageOffset() {
    if (!els.canvasStage || !els.canvasHost) return { dx: 0, dy: 0 };
    const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
    if (!renderArea) return { dx: 0, dy: 0 };
    const rRect = renderArea.getBoundingClientRect();
    const sRect = els.canvasStage.getBoundingClientRect();
    return { dx: rRect.left - sRect.left, dy: rRect.top - sRect.top };
  }

  function canvasBoxToStageRect(box) {
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!box || !vp || !jd?.Vec2 || box.w <= 0 || box.h <= 0) return null;
    const off = getRenderAreaStageOffset();
    const corners = [
      vp.canvasToScreen(jd.Vec2.of(box.x, box.y)),
      vp.canvasToScreen(jd.Vec2.of(box.x + box.w, box.y)),
      vp.canvasToScreen(jd.Vec2.of(box.x, box.y + box.h)),
      vp.canvasToScreen(jd.Vec2.of(box.x + box.w, box.y + box.h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (!corners.length) return null;
    const minX = Math.min(...corners.map((p) => p.x)) + off.dx;
    const minY = Math.min(...corners.map((p) => p.y)) + off.dy;
    const maxX = Math.max(...corners.map((p) => p.x)) + off.dx;
    const maxY = Math.max(...corners.map((p) => p.y)) + off.dy;
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  function getCardFigureScreenMetrics() {
    const q = state.board && state.board.question;
    if (!q || !state.editor?.viewport) return null;
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl) return null;
    const cardBox = safeElementBBox(cardEl);
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const figRegions = (Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [])
      .filter((r) => r && r.kind === 'figure' && r.rw > 0 && r.rh > 0);
    if (!figRegions.length) return null;

    let minRx = Infinity;
    let minRy = Infinity;
    let maxRx = -Infinity;
    let maxRy = -Infinity;
    const perFigStage = [];
    figRegions.forEach((r, idx) => {
      minRx = Math.min(minRx, r.rx);
      minRy = Math.min(minRy, r.ry);
      maxRx = Math.max(maxRx, r.rx + r.rw);
      maxRy = Math.max(maxRy, r.ry + r.rh);
      const cBox = {
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(4, r.rw * cardBox.w),
        h: Math.max(4, r.rh * cardBox.h),
      };
      const sBox = canvasBoxToStageRect(cBox);
      if (sBox) perFigStage.push({ index: Number(r.index ?? idx), stageRect: sBox, canvasBox: cBox });
    });
    const unionCanvas = {
      x: cardBox.x + minRx * cardBox.w,
      y: cardBox.y + minRy * cardBox.h,
      w: Math.max(4, (maxRx - minRx) * cardBox.w),
      h: Math.max(4, (maxRy - minRy) * cardBox.h),
    };
    const figScreen = canvasBoxToStageRect(unionCanvas);
    if (!figScreen) return null;

    const labelMeta = typeof cardEl.getAltText === 'function' ? parseQuestionCardLabel(cardEl.getAltText()) : { isCard: false };
    const isImageOnly = isImageOnlyQuestion(q);
    const figureWidth = labelMeta.isCard && Number(labelMeta.figureWidth) > 0
      ? Math.round(labelMeta.figureWidth)
      : (state.activeCardLayout?.figureWidth > 0 ? Math.round(state.activeCardLayout.figureWidth) : (isImageOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : 192));
    const layoutMode = labelMeta.isCard && labelMeta.layoutMode
      ? labelMeta.layoutMode
      : (state.activeCardLayout?.layoutMode || (isImageOnly ? 'column' : 'row'));

    return {
      cardEl,
      cardBox,
      figCanvas: unionCanvas,
      figScreen,
      perFigStage,
      figureWidth,
      layoutMode,
      isImageOnly,
    };
  }

  function findCardFigureAtStagePoint(stagePt) {
    if (!stagePt) return null;
    const metrics = getCardFigureScreenMetrics();
    if (!metrics) return null;
    for (let i = 0; i < metrics.perFigStage.length; i += 1) {
      const r = metrics.perFigStage[i].stageRect;
      if (
        stagePt.x >= r.x - 6 &&
        stagePt.x <= r.x + r.w + 6 &&
        stagePt.y >= r.y - 6 &&
        stagePt.y <= r.y + r.h + 6
      ) {
        return { ...metrics, hitFigureIdx: metrics.perFigStage[i].index };
      }
    }
    const u = metrics.figScreen;
    if (
      stagePt.x >= u.x - 6 &&
      stagePt.x <= u.x + u.w + 6 &&
      stagePt.y >= u.y - 6 &&
      stagePt.y <= u.y + u.h + 6
    ) {
      return { ...metrics, hitFigureIdx: 0 };
    }
    return null;
  }

  function findStandaloneImageAtScreenPoint(screenPt) {
    if (!screenPt || !state.editor?.image || !state.editor?.viewport) return null;
    const vp = state.editor.viewport;
    const elems = state.editor.image.getAllElements?.() || [];
    for (let i = elems.length - 1; i >= 0; i -= 1) {
      const el = elems[i];
      if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) continue;
      const r = elementToScreenRect(el, vp);
      if (!r) continue;
      if (
        screenPt.x >= r.x - 4 &&
        screenPt.x <= r.x + r.w + 4 &&
        screenPt.y >= r.y - 4 &&
        screenPt.y <= r.y + r.h + 4
      ) {
        return el;
      }
    }
    return null;
  }

  function findAnyCanvasImageAtScreenPoint(screenPt) {
    if (!screenPt || !state.editor?.image || !state.editor?.viewport) return null;
    const vp = state.editor.viewport;
    const elems = state.editor.image.getAllElements?.() || [];
    for (let i = elems.length - 1; i >= 0; i -= 1) {
      const el = elems[i];
      if (!el || !isCanvasImageComponent(el)) continue;
      const r = elementToScreenRect(el, vp);
      if (!r) continue;
      if (
        screenPt.x >= r.x &&
        screenPt.x <= r.x + r.w &&
        screenPt.y >= r.y &&
        screenPt.y <= r.y + r.h
      ) {
        return el;
      }
    }
    return null;
  }

  function hideCardFigBar() {
    state.cardFigBarOpen = false;
    if (els.cardFigBar) els.cardFigBar.hidden = true;
    if (els.cardFigHandle) els.cardFigHandle.classList.remove('is-active');
  }

  function openCardFigBar(figureIdx = 0) {
    state.cardFigBarOpen = true;
    state.cardFigBarFigureIdx = Math.max(0, Number(figureIdx) || 0);
    clearCanvasImageOverlay();
    hideSnapPill();
    syncCardFigureOverlay();
  }

  function syncCardFigureOverlay() {
    if (!els.cardFigHandle || !els.canvasStage) return;
    if (
      state.activeTool === 'select' ||
      state.cardFigDrag?.active ||
      state.imageDrag?.active ||
      state.shapeDrag?.active
    ) {
      els.cardFigHandle.hidden = true;
      if (els.cardFigBar) els.cardFigBar.hidden = true;
      return;
    }
    const metrics = getCardFigureScreenMetrics();
    if (!metrics) {
      els.cardFigHandle.hidden = true;
      hideCardFigBar();
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const r = metrics.figScreen;
    const hx = r.x + r.w;
    const hy = r.y + r.h;
    const visible = hx >= 20 && hx <= stageW - 10 && hy >= 58 && hy <= stageH - 12 && r.w >= 28 && r.h >= 24;
    if (!visible) {
      els.cardFigHandle.hidden = true;
      if (els.cardFigBar) els.cardFigBar.hidden = true;
      return;
    }
    els.cardFigHandle.style.left = `${Math.round(hx)}px`;
    els.cardFigHandle.style.top = `${Math.round(hy)}px`;
    els.cardFigHandle.hidden = false;
    els.cardFigHandle.classList.toggle('is-active', Boolean(state.cardFigBarOpen));

    if (els.cardFigBar) {
      if (!state.cardFigBarOpen) {
        els.cardFigBar.hidden = true;
      } else {
        if (els.cardFigSizeLabel) els.cardFigSizeLabel.textContent = `${metrics.figureWidth}px`;
        if (els.cardFigPresetBtn) {
          const isBig = metrics.isImageOnly ? metrics.figureWidth >= 620 : metrics.figureWidth >= 420;
          els.cardFigPresetBtn.textContent = isBig ? '紧凑' : '大图';
          els.cardFigPresetBtn.classList.toggle('is-active', isBig);
        }
        const barHalfW = 148;
        const left = Math.max(barHalfW, Math.min(stageW - barHalfW, r.x + r.w / 2));
        const preferBelow = r.y + r.h + 14;
        const showBelow = preferBelow + 38 <= stageH || r.y - 10 < 92;
        const top = showBelow ? Math.min(stageH - 42, preferBelow) : (r.y - 10);
        els.cardFigBar.style.left = `${Math.round(left)}px`;
        els.cardFigBar.style.top = `${Math.round(top)}px`;
        els.cardFigBar.classList.toggle('is-below', showBelow);
        els.cardFigBar.hidden = false;
      }
    }
  }

  function syncPopoverFigureSizeUI() {
    if (!els.popoverFigSizeRow || !els.popoverFigSizeSeg) return;
    const q = state.board && state.board.question;
    const hasMedia = Boolean(q && extractVisibleQuestionMedia(q).length > 0);
    els.popoverFigSizeRow.hidden = !hasMedia;
    if (!hasMedia) return;
    const curW = state.activeCardLayout?.figureWidth || state.cardFigureWidth || CARD_FIGURE_WIDTH_DEFAULT;
    let bestBtn = null;
    let bestDiff = Infinity;
    els.popoverFigSizeSeg.querySelectorAll('button[data-card-fig-preset]').forEach((btn) => {
      const v = Number(btn.dataset.cardFigPreset) || 280;
      const diff = Math.abs(v - curW);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestBtn = btn;
      }
      btn.classList.remove('is-active');
    });
    if (bestBtn) bestBtn.classList.add('is-active');
  }

  function clearCanvasImageOverlay() {
    state.activeImageOverlay = null;
    if (els.imageFrame) {
      els.imageFrame.hidden = true;
      els.imageFrame.classList.remove('is-subtle', 'is-armed-move');
    }
    if (els.imagePill) els.imagePill.hidden = true;
    if (!getActiveMovableShapeEntry()) setShapeMoveHover(false);
  }

  function selectCanvasImage(el, { showPill = true, subtle = false, armedMove = false } = {}) {
    if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) {
      clearCanvasImageOverlay();
      return;
    }
    state.activeImageOverlay = {
      element: el,
      showPill: Boolean(showPill),
      subtle: Boolean(subtle),
      armedMove: Boolean(armedMove),
    };
    if (showPill) {
      hideCardFigBar();
      hideSnapPill();
    }
    syncCanvasImageOverlay();
  }

  function syncCanvasImageOverlay() {
    if (!els.imageFrame || !els.imagePill || !els.canvasStage) return;
    const overlay = state.activeImageOverlay;
    if (
      !overlay?.element ||
      state.activeTool === 'select' ||
      state.imageDrag?.active ||
      state.cardFigDrag?.active ||
      state.shapeDrag?.active
    ) {
      els.imageFrame.hidden = true;
      els.imagePill.hidden = true;
      return;
    }
    const elems = state.editor?.image?.getAllElements?.() || [];
    if (!elems.includes(overlay.element)) {
      clearCanvasImageOverlay();
      return;
    }
    const box = safeElementBBox(overlay.element);
    const rect = box ? canvasBoxToStageRect(box) : null;
    if (!rect || rect.w < 12 || rect.h < 12) {
      els.imageFrame.hidden = true;
      els.imagePill.hidden = true;
      return;
    }
    els.imageFrame.style.left = `${Math.round(rect.x)}px`;
    els.imageFrame.style.top = `${Math.round(rect.y)}px`;
    els.imageFrame.style.width = `${Math.round(rect.w)}px`;
    els.imageFrame.style.height = `${Math.round(rect.h)}px`;
    els.imageFrame.classList.toggle('is-subtle', Boolean(overlay.subtle && !overlay.showPill));
    els.imageFrame.classList.toggle('is-armed-move', Boolean(overlay.armedMove));
    els.imageFrame.hidden = false;

    if (!overlay.showPill) {
      els.imagePill.hidden = true;
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    if (els.imageSizeLabel) {
      const figMeta = typeof overlay.element.getAltText === 'function'
        ? parseQuestionFigureLabel(overlay.element.getAltText())
        : { isFigure: false };
      if (figMeta.isFigure && window.QBCard) {
        const wMm = window.QBCard.pxToMm(box.w);
        const slotTag = figMeta.slot === 'stem' ? '题干图' : `选项${figMeta.slot}`;
        els.imageSizeLabel.textContent = `${slotTag} ${wMm}mm`;
      } else {
        els.imageSizeLabel.textContent = `${Math.round(box.w)}px`;
      }
    }
    const moveBtn = els.imagePill.querySelector('button[data-img-action="move"]');
    if (moveBtn) moveBtn.classList.toggle('is-active', Boolean(overlay.armedMove));
    const barHalfW = 136;
    const left = Math.max(barHalfW, Math.min(stageW - barHalfW, rect.x + rect.w / 2));
    const preferAbove = rect.y - 12;
    const showBelow = preferAbove < 92;
    const top = showBelow ? Math.min(stageH - 42, rect.y + rect.h + 12) : preferAbove;
    els.imagePill.style.left = `${Math.round(left)}px`;
    els.imagePill.style.top = `${Math.round(top)}px`;
    els.imagePill.classList.toggle('is-below', showBelow);
    els.imagePill.hidden = false;
  }

  function syncPhotoOverlays() {
    syncCardFigureOverlay();
    syncCanvasImageOverlay();
  }

  function syncQuestionCardReference() {
    const editor = state.editor;
    if (!editor?.image || typeof editor.image.getAllElements !== 'function') return;
    const elems = editor.image.getAllElements();
    if (state.questionCardElement && elems.includes(state.questionCardElement)) return;
    state.questionCardElement = null;
    const found = findLiveQuestionCardElement(elems);
    if (found) {
      state.questionCardRegionsQuestionId = '';
      void ensureQuestionCardRegions({ force: true });
    } else {
      state.questionCardRegions = [];
      state.questionCardRegionsQuestionId = '';
      state.activeCardLayout = null;
      syncCardFigureOverlay();
    }
  }

  function detachCardFigureToCanvas(figureIdx = 0) {
    const q = state.board && state.board.question;
    if (!q) return;
    const media = extractVisibleQuestionMedia(q);
    if (!media.length) return;
    const target = media[Math.min(Math.max(0, Number(figureIdx) || 0), media.length - 1)];
    if (!target || !target.url) return;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    hideCardFigBar();
    void insertImageUrlOntoCanvas(target.url, target.label || '题目配图', {
      belowCard: true,
      targetScreenWidth: Math.min(540, Math.max(380, Math.round(stageW * 0.5))),
    });
  }

  function scaleCanvasImageElement(el, factor) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!el || !editor || !jd?.Mat33 || !jd?.Vec2) return false;
    const elems = editor.image?.getAllElements?.() || [];
    if (!elems.includes(el)) return false;
    const box = safeElementBBox(el);
    if (!box || box.w <= 0 || box.h <= 0) return false;
    const nextW = box.w * factor;
    const nextH = box.h * factor;
    if (Math.min(nextW, nextH) < 36 || Math.max(nextW, nextH) > 3600) {
      showToast(factor > 1 ? '图片已放大到上限' : '图片已缩小到下限', 'info', 1400);
      return false;
    }
    const center = jd.Vec2.of(box.x + box.w / 2, box.y + box.h / 2);
    const mat = jd.Mat33.scaling2D(factor, center);
    const origZ = typeof el.getZIndex === 'function' ? el.getZIndex() : 0;
    const cmd = typeof el.setZIndexAndTransformBy === 'function'
      ? el.setZIndexAndTransformBy(mat, origZ, origZ)
      : el.transformBy(mat);
    state.suppressStrokeTelemetry = true;
    try {
      editor.dispatch(cmd);
    } finally {
      state.suppressStrokeTelemetry = false;
    }
    const figMeta = typeof el.getAltText === 'function' ? parseQuestionFigureLabel(el.getAltText()) : { isFigure: false };
    if (figMeta.isFigure && window.QBCard) {
      const updatedBox = safeElementBBox(el);
      if (updatedBox && updatedBox.w > 0) {
        persistQuestionFigureWidthMm(el, figMeta, window.QBCard.pxToMm(updatedBox.w));
      }
    }
    syncCanvasImageOverlay();
    return true;
  }

  function resetCanvasImageSize(el) {
    const box = safeElementBBox(el);
    if (!box || box.w <= 0) return false;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const vpScale = state.editor?.viewport?.getScaleFactor ? Math.max(0.25, state.editor.viewport.getScaleFactor()) : 1;
    const natW = Number(el?.image?.image?.width || 440);
    const targetScreenW = Math.min(520, Math.max(360, Math.min(natW, stageW * 0.48)));
    const targetCanvasW = targetScreenW / vpScale;
    const factor = targetCanvasW / box.w;
    if (Math.abs(factor - 1) < 0.02) return true;
    return scaleCanvasImageElement(el, factor);
  }

  function resetImageDragState() {
    state.imageDrag = {
      active: false,
      kind: null,
      mode: null,
      handle: null,
      element: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      origBBox: null,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: null,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    };
  }

  function restoreDetachedImageDrag(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !drag.element || !editor?.image) return;
    drag.detached = false;
    const el = drag.element;
    const alreadyIn = typeof editor.image.findParent === 'function'
      ? Boolean(editor.image.findParent(el))
      : (editor.image.getAllElements?.() || []).includes(el);
    if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
      editor.image.addComponentDirectly(el);
    }
  }

  function renderImageDragWetInk(drag) {
    const editor = state.editor;
    if (!drag?.element || !drag.currentMat || !editor?.display?.getWetInkRenderer || !editor?.viewport) return;
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    wet.pushTransform(drag.currentMat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(drag.currentMat.inverse())
        : vis;
      drag.element.render(wet, clip);
    } finally {
      wet.popTransform();
    }
  }

  function hidePhotoResizePreview() {
    if (els.photoResizePreview) els.photoResizePreview.hidden = true;
  }

  function showPhotoResizePreview(stageRect, badgeText) {
    if (!els.photoResizePreview || !stageRect) return;
    els.photoResizePreview.style.left = `${Math.round(stageRect.x)}px`;
    els.photoResizePreview.style.top = `${Math.round(stageRect.y)}px`;
    els.photoResizePreview.style.width = `${Math.max(16, Math.round(stageRect.w))}px`;
    els.photoResizePreview.style.height = `${Math.max(16, Math.round(stageRect.h))}px`;
    if (els.photoResizeBadge) els.photoResizeBadge.textContent = String(badgeText || '');
    els.photoResizePreview.hidden = false;
  }

  function cancelImageDrag() {
    const drag = state.imageDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedImageDrag(drag);
    resetImageDragState();
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    hidePhotoResizePreview();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');
    syncPhotoOverlays();
  }

  function cancelCardFigDrag() {
    if (!state.cardFigDrag?.active) return;
    state.cardFigDrag.active = false;
    state.cardFigDrag.pointerId = null;
    state.cardFigDrag.moved = false;
    hidePhotoResizePreview();
    syncCardFigureOverlay();
  }

  function cancelPhotoManipulations() {
    cancelCardFigDrag();
    cancelImageDrag();
  }

  function beginImageMoveDrag(evt, el, { mode = 'right', fromPill = false, fromArmedMove = false } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !el || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    cancelPhotoManipulations();
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    const origBBox = safeElementBBox(el);
    if (!screenPt || !origBBox) return false;
    const startCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    state.imageDrag = {
      active: true,
      kind: 'move',
      mode,
      handle: null,
      element: el,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: { x: startCanvas.x, y: startCanvas.y },
      origBBox,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: Boolean(fromPill),
      wasFromArmedMove: Boolean(fromArmedMove),
    };
    return true;
  }

  function beginImageResizeDrag(evt, el, handle) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !el || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    cancelPhotoManipulations();
    const origBBox = safeElementBBox(el);
    if (!origBBox || origBBox.w <= 0 || origBBox.h <= 0) return false;
    state.imageDrag = {
      active: true,
      kind: 'resize',
      mode: 'handle',
      handle: String(handle || 'se'),
      element: el,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: null,
      origBBox,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    };
    return true;
  }

  function updateImageDrag(evt) {
    const drag = state.imageDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    const thresholdPx = drag.mode === 'right' ? 5 : 2;
    if (!drag.moved) {
      if (moveDistPx < thresholdPx) return true;
      drag.moved = true;
      if (drag.mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      if (els.imageFrame) els.imageFrame.hidden = true;
      if (els.imagePill) els.imagePill.hidden = true;
      hideCardFigBar();
      hideSnapPill();
      if (els.canvasStage && drag.kind === 'move') els.canvasStage.classList.add('is-dragging-shape');
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.element) {
        editor.image.removeElementDirectly(drag.element);
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.imageDrag === drag && drag.active && drag.moved) {
            renderImageDragWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));

    if (drag.kind === 'move') {
      let dx = curCanvas.x - drag.startCanvas.x;
      let dy = curCanvas.y - drag.startCanvas.y;
      if (state.keyHold.shift) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      drag.dxCanvas = dx;
      drag.dyCanvas = dy;
      drag.currentMat = jd.Mat33.translation(jd.Vec2.of(dx, dy));
      if (drag.mode === 'right') state.suppressContextMenuUntil = Date.now() + 700;
      renderImageDragWetInk(drag);
      return true;
    }

    if (drag.kind === 'resize') {
      const spec = computeCornerResizeTransformSpec(drag.origBBox, drag.handle, { x: curCanvas.x, y: curCanvas.y });
      if (!spec) return true;
      drag.scaleFactor = spec.factor;
      drag.currentMat = jd.Mat33.scaling2D(spec.factor, jd.Vec2.of(spec.anchor.x, spec.anchor.y));
      renderImageDragWetInk(drag);
      const previewRect = canvasBoxToStageRect(spec.nextBox);
      if (previewRect) {
        const figMeta = typeof drag.element?.getAltText === 'function'
          ? parseQuestionFigureLabel(drag.element.getAltText())
          : { isFigure: false };
        const label = figMeta.isFigure && window.QBCard
          ? `${window.QBCard.pxToMm(spec.nextBox.w)}mm (${Math.round(spec.nextBox.w)} × ${Math.round(spec.nextBox.h)})`
          : `${Math.round(spec.nextBox.w)} × ${Math.round(spec.nextBox.h)}`;
        showPhotoResizePreview(previewRect, label);
      }
      return true;
    }
    return true;
  }

  function finishImageDrag(evt) {
    const drag = state.imageDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;
    const { element, kind, mode, moved, currentMat, dxCanvas, dyCanvas, scaleFactor, wasFromArmedMove } = drag;
    restoreDetachedImageDrag(drag);
    resetImageDragState();
    editor?.clearWetInk?.();
    hidePhotoResizePreview();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');

    if (moved && element && currentMat) {
      state.suppressPhotoOutsideClickUntil = Date.now() + 280;
      if (mode === 'right') state.suppressContextMenuUntil = Date.now() + 700;
      const figMeta = typeof element.getAltText === 'function'
        ? parseQuestionFigureLabel(element.getAltText())
        : { isFigure: false };
      let finalMat = currentMat;
      if (kind === 'move' && figMeta.isFigure && drag.origBBox && window.jsdraw?.Mat33 && window.jsdraw?.Vec2) {
        const anchorPos = resolveQuestionFigureAnchorCanvasPos(figMeta);
        if (anchorPos) {
          const vpScale = editor?.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1;
          const snap = computeFigureAnchorSnap(
            { x: drag.origBBox.x + dxCanvas, y: drag.origBBox.y + dyCanvas },
            anchorPos,
            vpScale,
            FIGURE_ANCHOR_SNAP_PX,
          );
          if (snap.snapped) {
            finalMat = window.jsdraw.Mat33.translation(
              window.jsdraw.Vec2.of(snap.x - drag.origBBox.x, snap.y - drag.origBBox.y),
            );
          }
        }
      }
      const changed = kind === 'move' ? Math.hypot(dxCanvas, dyCanvas) > 1e-3 : Math.abs(scaleFactor - 1) > 1e-3;
      if (changed) {
        const origZ = typeof element.getZIndex === 'function' ? element.getZIndex() : 0;
        const cmd = typeof element.setZIndexAndTransformBy === 'function'
          ? element.setZIndexAndTransformBy(finalMat, origZ, origZ)
          : element.transformBy(finalMat);
        state.suppressStrokeTelemetry = true;
        try {
          editor.dispatch(cmd);
        } finally {
          state.suppressStrokeTelemetry = false;
        }
        if (kind === 'resize' && figMeta.isFigure && window.QBCard) {
          const nextBox = safeElementBBox(element);
          if (nextBox && nextBox.w > 0) {
            const wMm = persistQuestionFigureWidthMm(element, figMeta, window.QBCard.pxToMm(nextBox.w));
            if (wMm) showToast(`已调整为 ${wMm}mm（Ctrl+Z 可撤销）`, 'info', 1400);
          }
        }
      } else {
        editor?.queueRerender?.();
      }
      selectCanvasImage(element, { showPill: true, subtle: false, armedMove: false });
      return true;
    }

    if (kind === 'move' && mode === 'left' && wasFromArmedMove && element) {
      selectCanvasImage(element, { showPill: true, subtle: false, armedMove: true });
    } else if (element && state.activeImageOverlay?.element === element) {
      syncCanvasImageOverlay();
    }
    return true;
  }

  function setupPhotoResizeInteractions() {
    if (els.cardFigHandle) {
      els.cardFigHandle.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0) return;
        evt.preventDefault();
        evt.stopPropagation();
        const metrics = getCardFigureScreenMetrics();
        if (!metrics) return;
        const vpScale = state.editor?.viewport?.getScaleFactor ? Math.max(0.25, state.editor.viewport.getScaleFactor()) : 1;
        const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
        const maxW = metrics.isImageOnly
          ? Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, Math.min(CARD_IMAGE_ONLY_WIDTH_MAX, stageW - 92))
          : Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(CARD_FIGURE_WIDTH_MAX, stageW - 108));
        const minW = metrics.isImageOnly ? CARD_IMAGE_ONLY_WIDTH_MIN : CARD_FIGURE_WIDTH_MIN;
        const aspect = metrics.figScreen.w / Math.max(1, metrics.figScreen.h);
        state.cardFigDrag = {
          active: true,
          pointerId: evt.pointerId,
          startClientX: evt.clientX,
          startClientY: evt.clientY,
          startFigW: metrics.figureWidth,
          targetFigW: metrics.figureWidth,
          startFigScreen: { ...metrics.figScreen },
          vpScale,
          aspect: Math.max(0.45, Math.min(3.2, aspect)),
          isImageOnly: metrics.isImageOnly,
          startLayoutMode: metrics.layoutMode,
          minW,
          maxW,
          moved: false,
        };
        try { els.cardFigHandle.setPointerCapture(evt.pointerId); } catch (_) {}
      });
    }

    if (els.cardFigBar) {
      els.cardFigBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.cardFigBar.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.cardFigBar.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-card-fig-action]');
        if (!btn) return;
        const action = btn.dataset.cardFigAction;
        const metrics = getCardFigureScreenMetrics();
        const isImgOnly = Boolean(metrics?.isImageOnly);
        const curW = metrics?.figureWidth || (isImgOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : state.cardFigureWidth || CARD_FIGURE_WIDTH_DEFAULT);
        if (action === 'shrink') {
          const step = curW >= 440 ? 80 : 60;
          void resizeQuestionCardFigure(curW - step);
        } else if (action === 'grow') {
          const step = curW >= 360 ? 80 : 60;
          void resizeQuestionCardFigure(curW + step);
        } else if (action === 'reset') {
          void resizeQuestionCardFigure(isImgOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : CARD_FIGURE_WIDTH_DEFAULT);
        } else if (action === 'toggle-large') {
          if (isImgOnly) {
            void resizeQuestionCardFigure(curW >= 620 ? 440 : 720);
          } else {
            void resizeQuestionCardFigure(curW >= 420 ? CARD_FIGURE_WIDTH_DEFAULT : 480);
          }
        } else if (action === 'detach') {
          detachCardFigureToCanvas(state.cardFigBarFigureIdx);
        }
      });
    }

    if (els.popoverFigSizeSeg) {
      els.popoverFigSizeSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-card-fig-preset]');
        if (!btn) return;
        const presetW = Number(btn.dataset.cardFigPreset) || CARD_FIGURE_WIDTH_DEFAULT;
        void resizeQuestionCardFigure(presetW);
      });
    }

    if (els.imageFrame) {
      els.imageFrame.addEventListener('pointerdown', (evt) => {
        const handleBtn = evt.target.closest('button[data-img-handle]');
        if (!handleBtn || evt.button !== 0) return;
        const targetEl = state.activeImageOverlay?.element;
        if (!targetEl) return;
        evt.preventDefault();
        evt.stopPropagation();
        beginImageResizeDrag(evt, targetEl, handleBtn.dataset.imgHandle);
      });
    }

    if (els.imagePill) {
      els.imagePill.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.imagePill.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.imagePill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-img-action]');
        if (!btn) return;
        const action = btn.dataset.imgAction;
        const targetEl = state.activeImageOverlay?.element;
        if (!targetEl || !state.editor || !window.jsdraw) {
          clearCanvasImageOverlay();
          return;
        }
        if (action === 'move') {
          const nextArmed = !state.activeImageOverlay?.armedMove;
          selectCanvasImage(targetEl, { showPill: true, subtle: false, armedMove: nextArmed });
          if (nextArmed) {
            showToast('按住图片拖动调整位置（也可直接右键拖动图片）', 'info', 2000);
          }
        } else if (action === 'shrink') {
          scaleCanvasImageElement(targetEl, 0.85);
        } else if (action === 'grow') {
          scaleCanvasImageElement(targetEl, 1.18);
        } else if (action === 'reset') {
          resetCanvasImageSize(targetEl);
        } else if (action === 'delete') {
          state.suppressStrokeTelemetry = true;
          try {
            state.editor.dispatch(new window.jsdraw.Erase([targetEl]));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          clearCanvasImageOverlay();
          showToast('已删除图片（Ctrl+Z 可恢复）', 'info', 1800);
        }
      });
    }
  }


  // ------------------------- 永久思考档案：异步增量记录 -------------------------

  const archiveRuntime = {
    client: null,
    panel: null,
    knownEls: new Map(),
    lastEls: null,
    loadedVersions: new WeakMap(),
    lastOpen: { boardId: '', at: 0 },
    initialized: false,
    nextCommandIsRedo: false,
  };

  function initArchiveRuntime() {
    if (archiveRuntime.initialized) return;
    archiveRuntime.initialized = true;
    // 局域网设备只保存白板，不启动仅限本机的思考档案客户端，也不向被拒绝的接口排队重试。
    if (document.documentElement?.dataset?.qbLan === '1') {
      document.getElementById('wbArchiveBtn')?.remove();
      return;
    }
    const api = window.WhiteboardArchive;
    if (!api || typeof api.createArchiveClient !== 'function') return;
    const client = api.createArchiveClient();
    archiveRuntime.client = client;
    try {
      client.bindLifecycle(window);
    } catch (_) {
      /* ignore lifecycle binding errors */
    }
    window.WhiteboardReplay?.mount({
      getBoard: () => state.board,
      freeze: () => serializeBoardSceneJson(state.editor),
      flush: () => client.retry(),
      renderMath: renderMathText,
      async branch(original, scene, svg, at) {
        if (state.board?.id !== original.id || state.saving) throw Error('请等当前白板保存完成再试');
        if (state.dirty && !(await saveCurrentBoard({ silent:true }))) throw Error('请先保存当前白板');
        if (state.board?.id !== original.id) throw Error('原页已切换，请重新打开回放');
        const created = await apiJson('/api/whiteboards', {
          method:'POST', body:JSON.stringify({
            publication_id:original.publication_id || null, ensure_latest:false,
            paper_style:original.paper_style, title:'重新探索 · '+new Date(at).toLocaleString('zh-CN'),
          }),
        });
        const id = created.board?.id;
        if (!created.created || !id || id===original.id) throw Error('没有确认新页，原页已保留');
        try {
          await writeBoard(id, {scene_json:scene, svg, stroke_count:0, mark_question_placed:true,
            archive_snapshot:'manual', archive_label:'重新探索的起点'});
        } catch (_) { throw Error('新页已创建，复制板书未成功。原页已保留。'); }
        client.record('page_created', {from_board:original.id, from_at:at}, {boardId:id});
        archiveRuntime.panel?.close();
        await loadBoardById(id);
        showToast('已在新草稿中继续，原页已保留','success');
      },
    });
    archiveRuntime.panel = api.mountArchivePanel({
      client,
      getBoardId: () => (state.board && state.board.id) || '',
      getBoardTitle: () => (state.board && state.board.title) || '',
      renderMathText: (el, text) => renderMathText(el, text),
      showToast: (message, kind) => showToast(message, kind || 'info'),
      onJumpBoard: (boardId) => {
        if (!boardId || boardId === ((state.board && state.board.id) || '')) return;
        void loadBoardById(boardId);
      },
      onSnapshotRequest: async () => {
        if (!state.board || !state.board.id) return false;
        const targetId = state.board.id;
        state.lastArchiveSnapshotResult = null;
        // 如果此刻正有一次自动保存在进行，先等它落盘，再带手动存档标记保存一次，避免读到上一版板书。
        for (let i = 0; i < 80 && state.saving; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!state.board || state.board.id !== targetId) return false;
        const ok = await saveCurrentBoard({ silent: true, archiveSnapshot: 'manual', archiveLabel: '手动存档' });
        const result = state.lastArchiveSnapshotResult;
        if (!ok || state.board?.id !== targetId || !result) {
          showToast('尚未确认这次板书快照，请稍后重试', 'error');
          return false;
        }
        if (result.duplicate) {
          showToast('当前板书与上一张快照相同，未重复保存', 'info');
        } else if (!result.stored) {
          showToast('未保存快照，请检查板书和档案服务后重试', 'error');
          return false;
        } else {
          showToast('已记下此刻板书', 'success');
        }
        return true;
      },
    });
  }

  function archiveCollectEls() {
    try {
      return state.editor && state.editor.image && typeof state.editor.image.getAllElements === 'function'
        ? state.editor.image.getAllElements()
        : [];
    } catch (_) {
      return [];
    }
  }

  // Save immutable serialized element versions. Ordinary pen strokes only
  // serialize the new objects. In-place moves and restyles compare versions.
  function archiveVersion(el, loaded = null) {
    const value = loaded || el.serialize();
    if (!value) throw new Error('unknown component');
    const shape = state.snappedShapeMap?.get(el);
    const version = { id: el.getId?.(), component: value,
      parametric: shape?.shape ? { shape: shape.shape, strokeConfig: shape.strokeConfig } : undefined };
    return loaded && !shape ? version : JSON.stringify(version);
  }

  function archiveReadVersion(version) {
    return typeof version === 'string' ? JSON.parse(version) : version;
  }

  function archiveSyncKnownElements(reset = false) {
    const current = archiveCollectEls();
    const prev = archiveRuntime.knownEls;
    const next = new Map();
    const added = [], removed = [], changed = [];
    const inplace = !reset && current.length === prev.size && current.every(el => prev.has(el));
    try {
      const last = archiveRuntime.lastEls;
      if (!reset && Array.isArray(last) && prev.size === last.length && current.length > last.length) {
        let appendOnly = true;
        for (let i = 0; i < last.length; i += 1) {
          if (current[i] !== last[i]) {
            appendOnly = false;
            break;
          }
        }
        if (appendOnly) {
          const addedFast = [];
          const pendingVersions = [];
          for (let i = last.length; i < current.length; i += 1) {
            const el = current[i];
            const value = archiveVersion(el);
            pendingVersions.push([el, value]);
            addedFast.push(JSON.parse(value));
          }
          for (const [el, value] of pendingVersions) prev.set(el, value);
          archiveRuntime.lastEls = current;
          return { added: addedFast, removed: [], changed: [] };
        }
      }
      for (const el of current) {
        const old = prev.get(el);
        const value = reset ? archiveVersion(el, archiveRuntime.loadedVersions.get(el))
          : (!old || inplace ? archiveVersion(el) : old);
        next.set(el, value);
        if (reset) continue;
        if (!old) added.push(JSON.parse(value));
        else if (old !== value && (typeof old === 'string' || JSON.stringify(old) !== value)) {
          changed.push({ before: archiveReadVersion(old), after: archiveReadVersion(value) });
        }
      }
      if (!reset) {
        for (const [el, value] of prev) if (!next.has(el)) removed.push(archiveReadVersion(value));
      }
      if (reset) archiveRuntime.loadedVersions = new WeakMap();
      archiveRuntime.knownEls = next;
      archiveRuntime.lastEls = current;
      return { added, removed, changed };
    } catch (_) {
      if (reset) archiveRuntime.knownEls = new Map();
      archiveRuntime.lastEls = null;
      showToast('部分图形无法记录，请保留白板并手动存档', 'error');
      return null;
    }
  }

  function archiveRecordBoardChange(kind, extra = {}) {
    const client = archiveRuntime.client;
    if (!client || !state.board?.id) return;
    const delta = archiveSyncKnownElements(false);
    if (!delta) return;
    const { added, removed, changed } = delta;
    let eventKind = kind;
    if (kind === 'done') {
      eventKind = removed.length ? 'stroke_erase' : (added.length ? 'stroke_add' : 'board_change');
    }
    const payload = {
      added: added.length, removed: removed.length, changed: changed.length,
      stroke_count: archiveRuntime.knownEls.size, ...extra,
      added_elements: added, removed_elements: removed, changed_elements: changed,
    };
    const raw = JSON.stringify(payload);
    if (raw.length <= 240000) {
      client.record(eventKind, payload);
      return;
    }
    // Split very large images / bulk erases below the server byte limit.
    const group = window.crypto?.randomUUID?.() || Date.now() + '-' + Math.random();
    const parts = [];
    for (let i = 0; i < raw.length;) {
      let end = Math.min(raw.length, i + 120000);
      if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1])) end--;
      parts.push(raw.slice(i, end));
      i = end;
    }
    parts.forEach((chunk, index) => client.record(index ? 'board_change' : eventKind, {
      group, index, count: parts.length, chunk,
      ...(index ? {} : { added: added.length, removed: removed.length }),
    }));
  }

  function archiveSetBoard(boardData, { fromCache = false } = {}) {
    const client = archiveRuntime.client;
    if (!client || !boardData || !boardData.id) return;
    const previousId = client.getBoardId();
    if (previousId && previousId !== boardData.id) {
      client.record('board_leave', { reason: 'switch' }, { boardId: previousId });
      state.archiveLastSnapshotAt = 0;
    }
    client.setBoard(boardData.id);
    archiveSyncKnownElements(true);
    const now = Date.now();
    if (archiveRuntime.lastOpen.boardId === boardData.id && now - archiveRuntime.lastOpen.at < 30000) {
      return;
    }
    archiveRuntime.lastOpen = { boardId: boardData.id, at: now };
    client.record('board_open', {
      title: String(boardData.title || '').slice(0, 120),
      from_cache: Boolean(fromCache),
      stroke_count: Number(boardData.stroke_count || 0),
      paper_style: String(boardData.paper_style || ''),
      has_question: Boolean(boardData.question),
    });
    window.setTimeout(() => {
      try {
        archiveRuntime.panel?.refreshIfOpen?.();
      } catch (_) {
        /* ignore panel refresh errors */
      }
    }, 180);
  }

  // ------------------------- 保存与载入 -------------------------

  // Keep the last PUT for each page ordered, without holding up another page.
  const boardWrites = new Map();
  const departures = new Map();
  let editRevision = 0;
  let activeSave = null;

  function writeBoard(id, body) {
    const prior = boardWrites.get(id);
    const write = (prior || Promise.resolve()).catch(() => {}).then(async () => {
      const result = await apiJson(`/api/whiteboards/${encodeURIComponent(id)}`, {
        method: 'PUT', body: JSON.stringify(body),
      });
      if (result?.board?.id !== id) throw new Error('未收到该页的保存确认');
      return result;
    }).finally(() => {
      if (boardWrites.get(id) === write) boardWrites.delete(id);
    });
    boardWrites.set(id, write);
    return write;
  }

  function scheduleAutoSave() {
    if (state.boardReadOnly || isCurrentBoardReadOnly()) return;
    editRevision++;
    state.dirty = true;
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      void saveCurrentBoard({ silent: true });
    }, 1800);
  }

  function setSyncBarVisible(visible) {
    if (els.syncBar) els.syncBar.hidden = !visible;
  }

  function flushDirtyBoardInBackground() {
    if (!state.dirty || !state.board?.id || !state.editor) return;
    if (state.boardReadOnly || isCurrentBoardReadOnly()) {
      state.dirty = false;
      return;
    }
    const outgoingId = state.board.id;
    const sceneJson = serializeBoardSceneJson(state.editor);
    // The next page reuses and clears this editor. Capture its SVG now.
    const svg = exportSvgText();
    if (!svg) throw new Error('上一页导出失败，已保留当前画布');
    const tel = state.monitor
      ? (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry() : state.monitor.getTelemetry?.())
      : null;
    const strokeCount = tel && typeof tel.stroke_count === 'number'
      ? tel.stroke_count
      : (state.board.stroke_count || 0);
    const paperStyle = state.paperStyle;
    const strokeTimeline = serializeStrokeTimeline();
    const snapshotBoard = {
      ...state.board,
      paper_style: paperStyle,
      stroke_count: strokeCount,
      scene_json: sceneJson,
      updated_at: new Date().toISOString(),
    };
    snapshotBoard.svg = svg;
    const body = {
      svg, paper_style: paperStyle, stroke_count: strokeCount,
      stroke_timeline: strokeTimeline, archive_snapshot: 'leave',
    };
    if (sceneJson) body.scene_json = sceneJson;
    editRevision++;
    state.dirty = false;
    clearTimeout(state.saveTimer);
    wbPerf.recordBackgroundSave();
    departures.set(outgoingId, snapshotBoard);
    if (boardCache) void boardCache.put(snapshotBoard);
    // Large boards exceed the browser's keepalive quota. Page switches are
    // in-document, so use a normal PUT and track it through acknowledgement.
    void writeBoard(outgoingId, body).then((data) => {
      if (departures.get(outgoingId) !== snapshotBoard) return;
      departures.delete(outgoingId);
      if (boardCache) void boardCache.put({ ...snapshotBoard, ...data.board, svg, scene_json: sceneJson });
    }).catch(() => {
      if (departures.get(outgoingId) !== snapshotBoard) return;
      if (state.board?.id === outgoingId) {
        state.dirty = true;
        setSaveBadge('保存失败', 'error');
      }
      showToast('上一页保存失败，内容暂存中。请回到该页点保存，暂勿关闭白板。', 'error', 6000);
    });
  }

  async function saveCurrentBoard({ silent = false, markQuestionPlaced = false, archiveSnapshot = '', archiveLabel = '' } = {}) {
    if (!state.board || !state.editor) return false;
    if (state.boardReadOnly || isCurrentBoardReadOnly()) {
      if (!silent) showToast(state.board?.lan_access?.reason || '当前白板为只读模式，无法修改。', 'info');
      return false;
    }
    if (state.saving) {
      if (state.dirty) {
        clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(() => { void saveCurrentBoard({ silent: true }); }, 800);
      }
      return false;
    }
    clearTimeout(state.saveTimer);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    const target = state.board.id;
    const revision = editRevision;
    const ticket = {};
    activeSave = ticket;
    const current = () => activeSave === ticket && target === state.board?.id && editRevision === revision;
    state.saving = true;
    setSaveBadge('正在保存…', 'dirty');
    try {
      const sceneJson = serializeBoardSceneJson(state.editor);
      const svg = await exportSvgTextAsync();
      if (!current()) return false;
      const tel = state.monitor
        ? (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry() : state.monitor.getTelemetry?.())
        : null;
      const strokeCount = tel && typeof tel.stroke_count === 'number'
        ? tel.stroke_count
        : (state.board.stroke_count || 0);
      // #70 Part 5: 初始自动贴题且 0 笔迹时跳过耗时的 2x PNG 二次编码，避免打开白板 500ms 后主线程掉帧
      const skipHeavyPreview = Boolean(markQuestionPlaced && strokeCount === 0);
      const previewDataUrl = skipHeavyPreview ? '' : await exportCompositedPngDataUrl();
      if (!current()) return false;
      const body = {
        svg,
        preview_data_url: previewDataUrl,
        paper_style: state.paperStyle,
        stroke_count: strokeCount,
        stroke_timeline: serializeStrokeTimeline(),
      };
      if (sceneJson) body.scene_json = sceneJson;
      if (markQuestionPlaced) body.mark_question_placed = true;
      let archiveReason = String(archiveSnapshot || '').trim();
      if (!archiveReason && !markQuestionPlaced && strokeCount > 0) {
        const lastArchiveAt = Number(state.archiveLastSnapshotAt || 0);
        if (!lastArchiveAt || Date.now() - lastArchiveAt >= 5 * 60 * 1000) archiveReason = 'periodic';
      }
      if (archiveReason) {
        body.archive_snapshot = archiveReason;
        if (archiveLabel) body.archive_label = String(archiveLabel);
      }
      const data = await writeBoard(target, body);
      if (!current()) return false;
      departures.delete(target);
      state.board = { ...state.board, ...data.board, svg, scene_json: sceneJson };
      if (boardCache) void boardCache.put(state.board);
      state.dirty = false;
      if (data && data.archive_snapshot) {
        state.lastArchiveSnapshotResult = data.archive_snapshot;
        if (archiveReason) state.archiveLastSnapshotAt = Date.now();
      }
      setSaveBadge(markQuestionPlaced ? '已就绪' : '已自动保存', 'clean');
      if (!silent) showToast('白板已保存', 'success');
      return true;
    } catch (err) {
      if (!current()) return false;
      state.dirty = true;
      setSaveBadge('保存失败', 'error');
      if (!silent) showToast(err.message || '保存白板失败', 'error');
      return false;
    } finally {
      if (activeSave === ticket) {
        activeSave = null;
        state.saving = false;
      }
    }
  }

  function setQuestionPopoverOpen(open) {
    const hasQuestion = Boolean(state.board && state.board.question);
    const show = hasQuestion && Boolean(open);
    if (els.questionBar) {
      els.questionBar.hidden = !show;
      els.questionBar.classList.toggle('is-collapsed', !show);
    }
    if (els.questionToggleBtn) {
      els.questionToggleBtn.setAttribute('aria-expanded', String(show));
    }
    if (els.questionCaret) {
      els.questionCaret.hidden = !hasQuestion;
    }
  }

  function renderQuestionHeader(question) {
    if (!question) {
      setQuestionPopoverOpen(false);
      els.saveSolutionImgBtn.disabled = true;
      els.headerTitle.textContent = (state.board && state.board.title) || '白板';
      return;
    }
    els.saveSolutionImgBtn.disabled = false;
    const numText = question.number ? `第 ${question.number} 题` : (question.display_name || '题目');
    els.headerTitle.textContent = numText;
    els.questionNumberChip.textContent = numText;
    const rawType = String(question.question_type || '').toLowerCase();
    const typeLabel = String(question.question_type_label || '').trim();
    const showType = Boolean(typeLabel) && rawType !== 'other' && rawType !== 'unknown' && typeLabel.toLowerCase() !== 'other';
    els.questionTypeChip.hidden = !showType;
    els.questionTypeChip.textContent = showType ? typeLabel : '';
    els.questionSource.textContent = question.source_filename || question.origin || '';
    els.questionSource.title = els.questionSource.textContent;
    // 默认收起浮卡，留出最大书写空白；点击左上角题号随时展开或贴入画布
    setQuestionPopoverOpen(false);

    const content = question.content || {};
    renderMathText(els.stemContent, content.stem || '（本题为原图题或暂无文字题干，可点击下方原图贴入画布）');

    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    els.optionsGrid.innerHTML = '';
    optKeys.forEach((key) => {
      const row = document.createElement('div');
      row.className = 'wb-option-item';
      const kSpan = document.createElement('span');
      kSpan.className = 'wb-option-key';
      kSpan.textContent = `${key}.`;
      const vSpan = document.createElement('span');
      renderMathText(vSpan, opts[key]);
      row.append(kSpan, vSpan);
      els.optionsGrid.appendChild(row);
    });

    els.figuresStrip.innerHTML = '';
    const allMedia = extractVisibleQuestionMedia(question);

    allMedia.forEach((item, idx) => {
      const label = `贴入${item.label || `配图 ${idx + 1}`}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-figure-chip';
      btn.title = '点击贴入白板，可直接在图上画辅助线';
      btn.innerHTML = `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(label)}"><span>+ ${escapeHtml(label)}</span>`;
      btn.addEventListener('click', () => {
        setQuestionPopoverOpen(false);
        void insertImageUrlOntoCanvas(item.url, label, { belowCard: true });
      });
      els.figuresStrip.appendChild(btn);
    });
    syncPopoverFigureSizeUI();
  }

  function renderBoardSelector() {
    const sel = els.boardSelect;
    sel.innerHTML = '';
    const list = state.siblings.length ? state.siblings : (state.board ? [state.board] : []);
    list.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.title || '白板草稿';
      if (state.board && item.id === state.board.id) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function updateQuestionNavUI() {
    const total = state.questionQueue.length;
    if (total <= 1) {
      els.questionNav.hidden = true;
      return;
    }
    els.questionNav.hidden = false;
    els.questionCounter.textContent = `${state.questionIndex + 1}/${total}`;
    els.prevQuestionBtn.disabled = state.questionIndex <= 0;
    els.nextQuestionBtn.disabled = state.questionIndex >= total - 1;
  }

  function canObserveBoard() {
    return Boolean(state.tutorRoute !== 'codex' && !isLanDevice() &&
      state.companionPluginActive && state.companionOpen && state.board &&
      !document.hidden && state.monitor?.getMode?.() === 'restrained' &&
      !state.monitor.isSnoozed?.() && !state.companionReviewRequested && !state.companionRetry);
  }

  function stopAutoObservation() {
    cancelPendingGreeting();
    cancelPendingPrethink();
    clearGesturePending();
    if (state.companionBusy && state.companionBusyIsAuto) abortPendingDeepThink({ silent: true });
  }

  function triggerSilentDream(trigger = 'idle', boardIdOverride = '') {
    if (!canObserveBoard()) return;
    const targetBoardId = boardIdOverride || state.board?.id || '';
    if (!targetBoardId) return;
    if (state.memoryInteractionEpoch <= state.memoryDreamedEpoch) return;
    if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;
    state.memoryDreamedEpoch = state.memoryInteractionEpoch;
    void fetch('/api/whiteboards/companion/memory/dream', {
      method: 'POST',
      keepalive: trigger === 'switch_board',
      headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger, board_id: targetBoardId, force: false }),
    }).catch(() => {
      /* 后台静默记忆整合失败绝不打扰正常做题 */
    });
  }

  function cacheBeforeServer(read, server) {
    // A successful server read can skip a slow IDB transaction. On failure
    // still let the local snapshot render before reporting the sync error.
    return Promise.race([read, server.then(() => null, () => read)]);
  }

  async function loadBoardById(boardId) {
    const isSwitch = Boolean(state.board?.id);
    if (isSwitch) wbPerf.resetForSwitch();
    if (state.board?.id && state.board.id !== boardId) {
      // P1.4 切题防串台：离开旧白板第一时刻即中止旧题在途伴学流并通知后端掐断上游请求
      abortPendingDeepThink({ removeStallTip: true, silent: true });
    }
    const loadToken = (state.boardLoadToken += 1);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    if (state.board?.id && state.board.id !== boardId) {
      triggerSilentDream('switch_board', state.board.id);
    }
    // #95 D: 脏保存改后台异步落盘，绝不串联阻塞新画板打开
    if (state.dirty) flushDirtyBoardInBackground();
    if (loadToken !== state.boardLoadToken) return;
    setSaveBadge('正在载入…');

    // #95 F: IndexedDB stale-while-revalidate —— 缓存命中即刻首帧出图，后台校准服务器最新版本
    const readPage = () => apiJson(`/api/whiteboards/${encodeURIComponent(boardId)}`);
    const pending = boardWrites.get(boardId);
    const serverPromise = pending ? pending.then(readPage, readPage) : readPage();
    let hydratedCache = null;
    if (boardCache) {
      const cached = await cacheBeforeServer(boardCache.get(boardId), serverPromise);
      if (cached && loadToken === state.boardLoadToken) {
        hydratedCache = cached;
        wbPerf.setCacheHit(true);
        wbPerf.mark('wb:board:fetched');
        setSyncBarVisible(true);
        await hydrateBoard(cached, { fromCache: true });
      }
    }

    const data = await serverPromise;
    setSyncBarVisible(false);
    if (loadToken !== state.boardLoadToken) return;
    const outgoing = departures.get(data.board?.id);
    const freshBoard = outgoing ? { ...data.board, ...outgoing, siblings: data.board.siblings } : data.board;
    if (boardCache && freshBoard && !outgoing) void boardCache.put(freshBoard);

    if (hydratedCache) {
      const newer = window.WhiteboardPerf
        ? window.WhiteboardPerf.isServerBoardNewer(hydratedCache, freshBoard)
        : true;
      if (!newer && !outgoing) {
        if (state.dirty) return;
        state.board = { ...state.board, ...freshBoard };
        state.siblings = Array.isArray(freshBoard.siblings) ? freshBoard.siblings : state.siblings;
        renderBoardSelector();
        setSaveBadge('已就绪', 'clean');
        return;
      }
      if (state.dirty) {
        // 用户在缓存首帧上已经开始落笔：不覆盖用户新笔迹，保留当前画布并更新元信息
        state.board = { ...state.board, siblings: freshBoard.siblings || state.siblings };
        renderBoardSelector();
        return;
      }
    } else {
      wbPerf.mark('wb:board:fetched');
    }
    await hydrateBoard(freshBoard);
  }

  async function openOrCreateForQuestion(publicationId, { forceNew = false } = {}) {
    const isSwitch = Boolean(state.board?.id);
    if (isSwitch) wbPerf.resetForSwitch();
    const loadToken = (state.boardLoadToken += 1);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    if (state.board?.id) {
      triggerSilentDream('switch_board', state.board.id);
    }
    // #95 D: 脏保存后台异步执行，不阻断新板打开
    if (state.dirty) flushDirtyBoardInBackground();
    if (loadToken !== state.boardLoadToken) return;
    setSaveBadge('正在打开…');

    const paperStylePref = readPref(STORAGE_KEYS.paperStyle, 'blank');
    // 局域网只读模式：仅读取已有白板展示，绝不发起会被 403 拒绝的 POST 创建请求。
    if (isLanDevice() && !isLanWriteEnabled() && !forceNew) {
      const query = publicationId ? `?publication_id=${encodeURIComponent(publicationId)}` : '?standalone=1';
      const listData = await apiJson(`/api/whiteboards${query}`);
      if (loadToken !== state.boardLoadToken) return;
      const boards = Array.isArray(listData.boards) ? listData.boards : [];
      if (boards.length > 0) {
        await loadBoardById(boards[boards.length - 1].id);
        return;
      }
      state.board = null;
      state.siblings = [];
      state.dirty = false;
      syncLanReadOnlyUI();
      setSaveBadge('暂无白板（只读）', 'clean');
      showToast('这道题目前还没有白板；如需新建并手写，请在电脑端开启「局域网手写协作」。', 'info', 4200);
      return;
    }
    const serverPromise = apiJson('/api/whiteboards', {
      method: 'POST',
      body: JSON.stringify({
        publication_id: publicationId || null,
        ensure_latest: !forceNew,
        paper_style: paperStylePref,
      }),
    });

    let hydratedCache = null;
    if (boardCache && publicationId && !forceNew) {
      const cached = await cacheBeforeServer(boardCache.getLatestForPub(publicationId), serverPromise);
      if (cached && loadToken === state.boardLoadToken) {
        hydratedCache = cached;
        wbPerf.setCacheHit(true);
        wbPerf.mark('wb:board:fetched');
        setSyncBarVisible(true);
        await hydrateBoard(cached, { fromCache: true });
      }
    }

    const data = await serverPromise;
    setSyncBarVisible(false);
    if (loadToken !== state.boardLoadToken) return;
    const outgoing = departures.get(data.board?.id);
    const freshBoard = outgoing ? { ...data.board, ...outgoing, siblings: data.board.siblings } : data.board;
    if (boardCache && freshBoard && !outgoing) void boardCache.put(freshBoard);

    if (hydratedCache) {
      const newer = window.WhiteboardPerf
        ? window.WhiteboardPerf.isServerBoardNewer(hydratedCache, freshBoard)
        : true;
      if (!newer && !outgoing) {
        if (state.dirty) return;
        state.board = { ...state.board, ...freshBoard };
        state.siblings = Array.isArray(freshBoard.siblings) ? freshBoard.siblings : state.siblings;
        renderBoardSelector();
        setSaveBadge('已就绪', 'clean');
        return;
      }
      if (state.dirty) {
        state.board = { ...state.board, siblings: freshBoard.siblings || state.siblings };
        renderBoardSelector();
        return;
      }
    } else {
      wbPerf.mark('wb:board:fetched');
    }
    await hydrateBoard(freshBoard);
  }

  function cancelPendingPrethink() {
    clearTimeout(state.prethinkTimer);
    state.prethinkTimer = null;
    if (state.prethinkAbortController) {
      try {
        state.prethinkAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.prethinkAbortController = null;
    }
  }

  function cancelPendingGreeting() {
    if (state.greetingTimer) {
      clearTimeout(state.greetingTimer);
      state.greetingTimer = null;
    }
  }

  function scheduleBoardGreeting(boardData) {
    cancelPendingGreeting();
    if (!canObserveBoard()) return;
    if (!boardData || !boardData.id) return;
    const apiReady = Boolean(state.companionApi && (state.companionApi.api_ready || state.companionApi.fast_brain?.ready));
    const personaKey = String(state.companionApi?.persona || state.companionApi?.persona?.key || 'lively');
    const hasTips = Array.isArray(state.companionTips) && state.companionTips.length > 0;
    const hasUserMessages = Array.isArray(state.companionTips) && state.companionTips.some((t) => Boolean(t?.user_message));
    const preCheck = shouldScheduleEntryGreeting({
      boardId: boardData.id,
      hasTips,
      hasUserMessages,
      strokeCount: Number(boardData.stroke_count || 0),
      lastGreetingAt: state.lastGreetingAt,
      lastUserActivityAt: state.lastUserActivityAt,
      unansweredCount: state.unansweredGreetingCount,
      nowMs: Date.now(),
      persona: personaKey,
      apiReady,
      panelOpen: !els.companionPanel?.hidden,
      alreadyGreetedBoard: state.greetedBoardIds.has(boardData.id),
    });
    if (!preCheck.allow) return;

    const targetBoardId = boardData.id;
    state.greetingTimer = setTimeout(() => {
      state.greetingTimer = null;
      if (!canObserveBoard() || state.board.id !== targetBoardId) return;
      const curApiReady = Boolean(state.companionApi && (state.companionApi.api_ready || state.companionApi.fast_brain?.ready));
      const curPersona = String(state.companionApi?.persona || state.companionApi?.persona?.key || 'lively');
      const curHasTips = Boolean(state.companionTips && state.companionTips.length > 0);
      const curHasUserMsgs = Boolean(state.companionTips && state.companionTips.some((t) => Boolean(t?.user_message)));
      const check = shouldScheduleEntryGreeting({
        boardId: targetBoardId,
        hasTips: curHasTips,
        hasUserMessages: curHasUserMsgs,
        strokeCount: Number(state.board.stroke_count || 0),
        lastGreetingAt: state.lastGreetingAt,
        lastUserActivityAt: state.lastUserActivityAt,
        unansweredCount: state.unansweredGreetingCount,
        nowMs: Date.now(),
        persona: curPersona,
        apiReady: curApiReady && !state.companionBusy,
        panelOpen: !els.companionPanel?.hidden,
        alreadyGreetedBoard: state.greetedBoardIds.has(targetBoardId),
      });
      if (!check.allow) return;
      state.greetedBoardIds.add(targetBoardId);
      void requestCompanionCheck({ trigger: 'auto_greeting', hintLevel: 1 });
    }, 1100);
  }

  function scheduleSilentPrethink(boardData) {
    if (state.prethinkAbortController) return;
    cancelPendingPrethink();
    if (!canObserveBoard()) return;
    if (!boardData || !boardData.id || !boardData.publication_id) return;
    if (boardData.companion_state?.blackboard?.prethink?.ready) return;
    if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;

    const targetBoardId = boardData.id;
    // 600ms 轻防抖：快速连翻多题时不浪费慢脑额度，停下看题的瞬间潜意识慢脑立刻启动后台推演与验算答案
    state.prethinkTimer = setTimeout(() => {
      state.prethinkTimer = null;
      if (!canObserveBoard() || state.board.id !== targetBoardId) return;
      if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;
      if (state.prethinkAttempts.has(targetBoardId) || state.companionBusy) return;
      state.prethinkAttempts.add(targetBoardId);
      const controller = new AbortController();
      state.prethinkAbortController = controller;
      void fetch(`/api/whiteboards/${encodeURIComponent(targetBoardId)}/companion/prethink`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then((resp) => resp.json().catch(() => ({})))
        .then((data) => {
          if (state.prethinkAbortController === controller) state.prethinkAbortController = null;
          if (data && data.ready && state.board && state.board.id === targetBoardId) {
            state.board.companion_state = state.board.companion_state || {};
            state.board.companion_state.blackboard = state.board.companion_state.blackboard || {};
            state.board.companion_state.blackboard.prethink = { ready: true };
          }
        })
        .catch(() => {
          if (state.prethinkAbortController === controller) state.prethinkAbortController = null;
        });
    }, 600);
  }

  async function hydrateBoard(boardData, { fromCache = false } = {}) {
    // A last stroke can land while the next page is being fetched.
    if (state.dirty && state.board?.id !== boardData.id) flushDirtyBoardInBackground();
    const unsaved = departures.get(boardData.id);
    if (unsaved) boardData = { ...boardData, ...unsaved, siblings: boardData.siblings };
    editRevision++;
    activeSave = null;
    state.saving = false;
    clearTimeout(state.saveTimer);
    const emptyShell = !state.board && !state.dirty && state.editor
      && state.editor.image?.getAllElements?.().length === 0;
    state.autoPlaceToken += 1;
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    cancelPendingPrethink();
    cancelPendingGreeting();
    abortPendingDeepThink({ removeStallTip: false, silent: true });
    clearGesturePending();
    state.board = boardData;
    state.companionReviewRequested = false;
    clearLessonRetry();
    state.memoryInteractionEpoch = 0;
    state.memoryDreamedEpoch = 0;
    state.companionTurnId = Number(boardData.companion_state?.blackboard?.latest_turn_id || 0);
    state.siblings = Array.isArray(boardData.siblings) ? boardData.siblings : [boardData];
    state.dirty = false;
    state.solutionRevealed = false;
    state.lastCheckedSnapshot = '';
    state.lastSentStrokeSnapshot = null;
    state.seenStrokeElements.clear();
    state.lastBatchStrokeElements = [];
    state.questionCardElement = null;
    state.questionCardRegions = [];
    state.questionCardRegionsQuestionId = '';
    state.activeCardLayout = null;
    hideCardFigBar();
    clearCanvasImageOverlay();
    state.quietNodText = '';
    state.quietNodUntil = 0;
    state.lastCompanionSpokenAt = 0;
    state.strokesAtLastCompanionTip = null;
    state.unansweredAutoTips = 0;
    state.avatarMood = 'calm';
    state.avatarMoodUntil = 0;
    clearSpatialPins();
    clearVisualCues();
    state.canvasHistoryFrames = [];
    clearTimeout(state.historyFrameTimer);
    state.historyFrameTimer = null;
    state.companionTips = Array.isArray(boardData.companion_state?.tips)
      ? boardData.companion_state.tips.map((tip) => ({ ...tip, collapsed: false }))
      : [];

    const editor = emptyShell ? state.editor : mountEditor();
    if (!editor) return;

    state.suppressCommandEvents = true;
    try {
      applyPaperStyle(boardData.paper_style || 'blank', { persist: false, applyToEditor: true });
      // #95 补充根因: 优先用 js-draw 结构化 JSON 一次性批量注入（跳过 XML/DOMParser 与逐 path 重建），失败时无缝回退 SVGLoader
      let hydratedViaJson = false;
      if (boardData.scene_json && Array.isArray(boardData.scene_json.elements)) {
        hydratedViaJson = hydrateEditorFromSceneJson(editor, boardData.scene_json);
        if (hydratedViaJson) {
          wbPerf.setHydrateMode('json');
          reframeBoardForStage({ mode: 'initial' });
        }
      }
      if (!hydratedViaJson && boardData.svg && boardData.svg.trim()) {
        wbPerf.setHydrateMode('svg');
        await loadBoardSvg(editor, boardData.svg);
        // #87 P0: 从保存的 SVG data-wb-shape 属性无损恢复参数化几何与圆内接多边形元数据
        restoreParametricShapesFromSvg(boardData.svg, editor);
        // loadFrom 默认会把导出矩形居中缩放，恢复 1:1 顶部对齐视野并在当前可用舞台内自适应居中，避免被右侧伴学栏遮挡
        reframeBoardForStage({ mode: 'initial' });
      } else if (!hydratedViaJson) {
        wbPerf.setHydrateMode('empty');
      }
    } catch (err) {
      showToast(`载入旧笔迹时遇到格式异常：${err.message || ''}`, 'error');
    } finally {
      state.suppressCommandEvents = false;
    }

    wbPerf.setStrokeCount(Number(boardData.stroke_count || 0));
    wbPerf.mark('wb:strokes:hydrated');

    if (state.monitor) {
      state.monitor.reset(Date.now(), Number(boardData.stroke_count || 0));
    }

    renderQuestionHeader(boardData.question || null);
    renderBoardSelector();
    updateQuestionNavUI();
    renderCompanionFeed();
    updateRhythmUI();
    setProgressPercent(Number(boardData.companion_state?.last_progress || 0));
    setSaveBadge(fromCache ? '正在同步…' : '已就绪', 'clean');

    const elements = typeof editor.image?.getAllElements === 'function' ? editor.image.getAllElements() : [];
    const existingCard = findLiveQuestionCardElement(elements);
    if (existingCard) {
      state.questionCardElement = existingCard;
      const regionBoardId = boardData.id;
      const scheduleRegions = () => {
        if (state.board && state.board.id === regionBoardId) {
          void ensureQuestionCardRegions({ force: true });
        }
      };
      scheduleIdleTask(scheduleRegions, { timeout: 600 });
    }
    syncStrokeTimeline({
      now: Date.now(),
      isHydrate: true,
      savedTimeline: boardData.companion_state?.stroke_timeline,
    });
    const alreadyPlaced = Boolean(boardData.companion_state?.question_placed);
    const isFreshEmpty =
      !String(boardData.svg || '').trim() &&
      !(boardData.scene_json && Array.isArray(boardData.scene_json.elements) && boardData.scene_json.elements.length > 0) &&
      elements.length === 0 &&
      Number(boardData.stroke_count || 0) === 0 &&
      !boardData.has_preview &&
      !alreadyPlaced;
    if (els.stampQuestionBtn) {
      els.stampQuestionBtn.textContent = alreadyPlaced || elements.length > 0 || isFreshEmpty ? '再贴一份' : '贴入画布';
    }
    if (boardData.question && isFreshEmpty && !fromCache && !isCurrentBoardReadOnly()) {
      const expectedToken = state.autoPlaceToken;
      requestAnimationFrame(() => {
        if (state.autoPlaceToken === expectedToken) {
          void placeQuestionCardOnCanvas({ auto: true });
        }
      });
    }
    syncLanReadOnlyUI();

    // 更新浏览器地址栏：首次打开用 replaceState，切到另一块白板时用 pushState 让浏览器后退键可逐级返回。
    try {
      const url = new URL(window.location.href);
      const prevBoardId = (url.searchParams.get('board') || '').trim();
      url.searchParams.set('board', boardData.id);
      if (prevBoardId && prevBoardId !== boardData.id && !state._hydratingFromPopstate) {
        window.history.pushState({ boardId: boardData.id }, '', url.toString());
      } else {
        window.history.replaceState({ boardId: boardData.id }, '', url.toString());
      }
    } catch (_) {
      /* ignore history update errors */
    }
    if (els.monitorLink && boardData && boardData.id) {
      els.monitorLink.href = `/whiteboard/monitor?board=${encodeURIComponent(boardData.id)}`;
    }
    if (!fromCache) {
      scheduleIdleTask(() => {
        if (state.board && state.board.id === boardData.id) {
          scheduleSilentPrethink(boardData);
          scheduleBoardGreeting(boardData);
        }
      }, { timeout: 900 });
    }
    archiveSetBoard(boardData, { fromCache });
    if (!isLanDevice()) void loadLocalHistory(boardData);
    if (unsaved && departures.get(boardData.id) === unsaved && !boardWrites.has(boardData.id)) {
      state.dirty = true;
      setSaveBadge('保存失败，点保存重试', 'error');
    }
    requestAnimationFrame(() => {
      wbPerf.mark('wb:interactive');
      wbPerf.flushConsoleLog();
    });
  }

  // ------------------------- 右侧伴学 Agent 逻辑 -------------------------

  function setCompanionMode(mode) {
    const normalized = (state.monitor && typeof state.monitor.setMode === 'function' ? state.monitor.setMode(mode) : null) || 'manual';
    if (normalized === 'manual') stopAutoObservation();
    writePref(STORAGE_KEYS.companionMode, normalized);
    if (els.companionModeSeg) {
      els.companionModeSeg.querySelectorAll('button[data-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.mode === normalized);
      });
    }
    updateRhythmUI();
    renderCompanionFeed();
    if (state.companionPluginActive && normalized === 'restrained') {
      if (!state.companionApi.api_ready) {
        showToast('已开启本地观察；请先在设置里配置伴学模型', 'info', 3400);
      } else {
        showToast('已开启自主伴学：你写顺时我保持静默，卡住或画 ? 时轻声提醒', 'success', 3200);
      }
    }
  }

  function setProgressPercent(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    if (els.progressFill) els.progressFill.style.width = `${clamped}%`;
  }

  function setCompanionDots(stateClass) {
    if (els.companionDot) {
      els.companionDot.className = `wb-status-dot ${stateClass}`;
    }
    if (els.topCompanionDot) {
      els.topCompanionDot.className = `wb-status-dot ${stateClass} wb-companion-corner-dot`;
    }
  }

  const VALID_AVATAR_MOODS = new Set(['cheer', 'proud', 'pat', 'sweat', 'shock', 'smug', 'think', 'coffee']);

  function setTransientAvatarMood(mood, durationMs = 18_000) {
    const clean = String(mood || '').trim().toLowerCase();
    if (!VALID_AVATAR_MOODS.has(clean)) return;
    state.avatarMood = clean;
    state.avatarMoodUntil = Date.now() + Math.max(4_000, Number(durationMs) || 18_000);
  }

  function formatWaitingElapsed(startedAt) {
    const ts = Number(startedAt || 0);
    if (!ts) return '';
    const secs = Math.floor((Date.now() - ts) / 1000);
    if (secs < 1) return '';
    if (secs < 60) return `已等待 ${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `已等待 ${mins}m ${String(rem).padStart(2, '0')}s`;
  }

  function syncWaitingStatusDom() {
    if (!els.companionFeed) return;
    const stageText = state.activeStageLabel || state.activeThinkingCaption || '正在思考你的问题…';
    const elapsedText = formatWaitingElapsed(state.waitingStartedAt);
    els.companionFeed.querySelectorAll('.wb-wait-stage-label').forEach((node) => {
      node.textContent = stageText;
    });
    els.companionFeed.querySelectorAll('.wb-wait-elapsed').forEach((node) => {
      node.textContent = elapsedText;
      node.hidden = !elapsedText;
    });
  }

  function buildWaitingStatusBubble({ label = '', forTipId = '' } = {}) {
    const bubble = document.createElement('div');
    bubble.className = 'wb-typing-bubble wb-deep-thinking-bubble wb-wait-bubble';
    if (forTipId) bubble.dataset.forTipId = forTipId;
    const text = String(label || state.activeStageLabel || state.activeThinkingCaption || '正在思考你的问题…').trim();
    bubble.setAttribute('aria-label', text);

    const dots = document.createElement('span');
    dots.className = 'wb-thinking-dots';
    dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i += 1) {
      dots.appendChild(document.createElement('i'));
    }

    const stageSpan = document.createElement('span');
    stageSpan.className = 'wb-typing-caption wb-wait-stage-label';
    stageSpan.textContent = text;

    const elapsedSpan = document.createElement('span');
    elapsedSpan.className = 'wb-wait-elapsed';
    const elapsedText = formatWaitingElapsed(state.waitingStartedAt);
    elapsedSpan.textContent = elapsedText;
    elapsedSpan.hidden = !elapsedText;

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'wb-wait-stop-btn';
    stopBtn.textContent = '停止生成';
    stopBtn.addEventListener('click', () => {
      abortPendingDeepThink({ removeStallTip: true });
      showToast('已停止生成', 'info', 2000);
    });

    bubble.append(dots, stageSpan, elapsedSpan, stopBtn);
    return bubble;
  }

  function updateRhythmUI() {
    if (!state.monitor) return;
    const now = Date.now();
    const info = (typeof state.monitor.describePhase === 'function' ? state.monitor.describePhase(now) : null) || {};
    const telemetry = info.telemetry
      || (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry(now) : state.monitor.getTelemetry?.(now))
      || { stroke_count: 0, elapsed_seconds: 0 };
    const sched = typeof state.monitor.scheduleInfo === 'function' ? state.monitor.scheduleInfo(now) : null;
    const nodActive = Boolean(state.quietNodText && state.quietNodUntil > now);
    const modelConnected = Boolean(state.companionApi && (state.companionApi.api_ready || state.companionApi.fast_brain?.ready));
    if (els.rhythmPhase) {
      if (state.companionBusy) {
        const stageText = state.activeStageLabel || state.activeThinkingCaption || (state.companionBusyBrain === 'deep' ? '正在仔细思考…' : '正在读取你的板书…');
        const elapsed = formatWaitingElapsed(state.waitingStartedAt);
        els.rhythmPhase.textContent = elapsed ? `${stageText}（${elapsed.replace('已等待 ', '')}）` : stageText;
        syncWaitingStatusDom();
      } else if (state.tutorRoute === 'codex') {
        els.rhythmPhase.textContent = 'Codex · 按需讲解';
      } else if (!modelConnected) {
        els.rhythmPhase.textContent = '未接入模型';
      } else if (nodActive) {
        els.rhythmPhase.textContent = `✓ ${state.quietNodText}`;
      } else {
        els.rhythmPhase.textContent = info.label || '手动模式';
      }
      if (state.tutorRoute === 'codex') {
        els.rhythmPhase.setAttribute('data-tip', '仅处理主动提问，使用本机 Codex 桥接服务');
      } else if (!modelConnected && !state.companionBusy) {
        els.rhythmPhase.setAttribute('data-tip', '尚未配置并测通伴学模型，请先前往设置接入');
      } else if (state.monitor.getMode() === 'restrained' && info.budget) {
        const nextHint = sched && sched.hasSchedule && sched.secondsUntilNext !== null
          ? `约 ${sched.secondsUntilNext}s 后回看`
          : '等待有新笔迹后自主观察';
        els.rhythmPhase.setAttribute(
          'data-tip',
          `自主伴学 · ${nextHint} · 本页剩余 ${info.budget.remaining}/${info.budget.limit} 次`,
        );
      } else {
        els.rhythmPhase.setAttribute('data-tip', '手动模式 · 随时点下方按钮看进度');
      }
    }
    if (els.strokeMetric) els.strokeMetric.textContent = `${Number(telemetry.stroke_count || 0)} 笔`;
    if (els.timerMetric) els.timerMetric.textContent = window.WhiteboardCompanion.formatDuration(Number(telemetry.elapsed_seconds || 0));

    if (els.snoozeBtn) {
      const snoozed = info.code === 'snoozed';
      els.snoozeBtn.classList.toggle('is-active', snoozed);
      const label = snoozed ? '免打扰中（点击恢复）' : '免打扰 5 分钟';
      els.snoozeBtn.setAttribute('data-tip', label);
      els.snoozeBtn.setAttribute('aria-label', label);
    }

    const hasUnreadCollapsed = state.companionTips.some((item) => item.collapsed && !item.dismissed);
    const moodActive = Boolean(state.avatarMood && state.avatarMood !== 'calm' && state.avatarMoodUntil > now);
    let panelMood = 'calm';
    if (info.code === 'snoozed') {
      setCompanionDots('is-snoozed');
      panelMood = 'snoozed';
    } else if (state.companionBusy || state.pendingUser) {
      setCompanionDots('is-watching');
      panelMood = 'thinking';
    } else if (nodActive) {
      setCompanionDots('is-nod');
      panelMood = 'nod';
    } else if (moodActive) {
      setCompanionDots(state.avatarMood === 'shock' ? 'is-tip' : 'is-calm');
      panelMood = state.avatarMood;
    } else if (hasUnreadCollapsed || state.spatialPins.length > 0) {
      setCompanionDots('is-tip');
      panelMood = 'tip';
    } else {
      setCompanionDots('is-calm');
    }
    if (els.companionPanel) els.companionPanel.dataset.mood = panelMood;
  }

  function abortPendingDeepThink({ removeStallTip = false, silent = false } = {}) {
    state.pendingUser = null;
    const activeReqId = String(state.activeCompanionRequestId || '').trim();
    const activeBoardId = String(state.activeCompanionBoardId || state.board?.id || '').trim();
    state.activeCompanionRequestId = '';
    state.activeCompanionBoardId = '';
    if (activeReqId && activeBoardId) {
      // 同步通知 Django 与伴学 Sidecar 立即强杀在途上游模型 HTTP 连接，避免停止后继续烧算力或写入记忆
      try {
        void fetch(`/api/whiteboards/${encodeURIComponent(activeBoardId)}/companion/cancel`, {
          method: 'POST',
          keepalive: true,
          headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ request_id: activeReqId }),
        }).catch(() => {});
      } catch (_) {
        /* ignore cancel network error */
      }
    }
    if (state.fastAbortController) {
      try {
        state.fastAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.fastAbortController = null;
    }
    if (state.deepAbortController) {
      try {
        state.deepAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.deepAbortController = null;
    }
    if (state.streamRafId) {
      cancelAnimationFrame(state.streamRafId);
      state.streamRafId = null;
      state.streamPendingTipId = '';
    }
    state.companionSeq += 1;
    // 永不撤回已有正文或挂有用户提问的气泡，仅清理纯空白占位并熄灭思考指示
    state.companionTips = state.companionTips.filter((t) => {
      const hasVisibleText = Boolean(String(t.suggestion || t.headline || '').trim());
      const hasUserTurn = Boolean(t.user_message || t.user_image_url);
      if (hasVisibleText || hasUserTurn) {
        if (t.deepPending) t.deepPending = false;
        if (t.streaming) t.streaming = false;
        if (t.thinkingCaption) t.thinkingCaption = '';
        return true;
      }
      return !(removeStallTip || t.deepPending || t.streaming);
    });
    state.companionBusy = false;
    state.companionBusyBrain = '';
    state.companionBusyIsAuto = false;
    state.activeThinkingCaption = '';
    state.activeStageLabel = '';
    state.waitingStartedAt = 0;
    if (state.monitor) state.monitor.setInFlight(false);
    if (!silent) {
      renderCompanionFeed();
      updateRhythmUI();
    }
  }

  function isCompanionStickersEnabled() {
    return Boolean(state.companionApi?.stickers_enabled);
  }

  function syncPersonaUI() {
    const displayLabel = String(state.companionApi?.custom_persona_name || '').trim() || TEACHER_COPY.label;
    if (els.personaPillText) els.personaPillText.textContent = displayLabel;
    syncAvatarUI();
  }

  function activeCustomAvatarUrl() {
    return String(state.companionApi?.avatar_url || '').trim();
  }

  function activeAvatarInfo() {
    const customUrl = activeCustomAvatarUrl();
    if (customUrl) {
      return { mode: 'custom', presetKey: null, url: customUrl };
    }
    const url = state.useInlinePresetAvatars ? PRESET_AVATAR_FALLBACK_DATA.gentle : '/whiteboard/avatars/gentle.webp?v=1';
    return { mode: 'auto', presetKey: 'gentle', url };
  }

  function applyInlinePresetFallbackToDom() {
    if (!els.companionPanel) return;
    els.companionPanel.querySelectorAll('img[data-avatar-preset]').forEach((img) => {
      const key = String(img.dataset.avatarPreset || '').trim();
      const fallback = PRESET_AVATAR_FALLBACK_DATA[key];
      if (fallback && img.getAttribute('src') !== fallback) {
        img.src = fallback;
      }
    });
  }

  function syncAvatarUI() {
    const info = activeAvatarInfo();
    const hasImg = Boolean(info.url);
    if (els.heroAvatarSvg) {
      els.heroAvatarSvg.hidden = hasImg;
    }
    if (els.heroAvatarImg) {
      els.heroAvatarImg.hidden = !hasImg;
      if (hasImg) {
        if (info.presetKey) {
          els.heroAvatarImg.dataset.avatarPreset = info.presetKey;
        } else {
          delete els.heroAvatarImg.dataset.avatarPreset;
        }
        if (els.heroAvatarImg.getAttribute('src') !== info.url) {
          els.heroAvatarImg.src = info.url;
        }
      } else {
        delete els.heroAvatarImg.dataset.avatarPreset;
        els.heroAvatarImg.removeAttribute('src');
      }
    }
    if (els.avatarBtn) {
      els.avatarBtn.classList.toggle('has-custom-avatar', info.mode === 'custom');
    }
    if (els.avatarModeBadge) {
      els.avatarModeBadge.textContent = info.mode === 'custom' ? '自定义图片' : '默认头像';
    }
    if (els.resetAvatarBtn) {
      els.resetAvatarBtn.disabled = info.mode === 'auto';
    }
  }

  function toggleAvatarPopover(forceOpen) {
    if (!els.avatarPopover || !els.avatarBtn) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.avatarPopover.hidden;
    if (willOpen) {
      toggleBrainDrawer(false);
    }
    els.avatarPopover.hidden = !willOpen;
    els.avatarBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) syncAvatarUI();
  }

  async function uploadCompanionAvatar(file) {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      showToast('头像图片不能超过 4 MB', 'error', 2800);
      return;
    }
    if (els.uploadAvatarBtn) els.uploadAvatarBtn.disabled = true;
    try {
      const formData = new FormData();
      formData.append('file', file);
      const resp = await fetch('/api/whiteboards/companion/avatar', {
        method: 'POST',
        body: formData,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `上传失败 (${resp.status})`);
      }
      if (data.status) {
        applyCompanionStatusUI(data.status);
      } else {
        state.companionApi = { ...(state.companionApi || {}), avatar_url: data.avatar_url || '' };
        syncAvatarUI();
        renderCompanionFeed();
      }
      toggleAvatarPopover(false);
      showToast('已更换伴学头像', 'success', 2000);
    } catch (err) {
      showToast(err.message || '更换头像失败', 'error', 3000);
    } finally {
      if (els.uploadAvatarBtn) els.uploadAvatarBtn.disabled = false;
      if (els.avatarFileInput) els.avatarFileInput.value = '';
    }
  }

  async function resetCompanionAvatar() {
    const hasCustom = Boolean(activeCustomAvatarUrl());
    if (!hasCustom) return;
    if (els.resetAvatarBtn) els.resetAvatarBtn.disabled = true;
    try {
      const data = await apiJson('/api/whiteboards/companion/avatar', { method: 'DELETE' });
      if (data.status) {
        applyCompanionStatusUI(data.status);
      } else {
        state.companionApi = { ...(state.companionApi || {}), avatar_url: '' };
        syncAvatarUI();
        renderCompanionFeed();
      }
      toggleAvatarPopover(false);
      showToast('已恢复老师的默认头像', 'success', 2000);
    } catch (err) {
      showToast(err.message || '恢复默认头像失败', 'error', 3000);
      syncAvatarUI();
    }
  }

  function syncBrainPillUI() {
    if (!els.brainBtn) return;
    const api = state.companionApi || {};
    els.brainBtn.classList.toggle('is-unready', state.tutorRoute !== 'codex' && !api.api_ready);
    els.brainBtn.dataset.tip = state.tutorRoute === 'codex' || api.api_ready ? '模型设置' : '请配置伴学模型';
  }

  const WB_CUSTOM_MODEL_OPT = '__custom__';

  function wbSettingsHrefWithReturn(hash = '#apiSettingsCredentialPanel') {
    const ret = `${window.location.pathname}${window.location.search || ''}`;
    return `/settings?return=${encodeURIComponent(ret)}${hash}`;
  }

  function syncWhiteboardSettingsLinks() {
    document.querySelectorAll('a[href^="/settings"]').forEach((anchor) => {
      const raw = anchor.getAttribute('href') || '';
      const hashIdx = raw.indexOf('#');
      const hash = hashIdx >= 0 ? raw.slice(hashIdx) : '#apiSettingsCredentialPanel';
      anchor.setAttribute('href', wbSettingsHrefWithReturn(hash));
    });
  }

  function fillBrainModelSelect(selectEl, inputEl, models, targetValue) {
    if (!selectEl) return;
    const clean = Array.from(new Set((models || []).map((m) => String(m || '').trim()).filter(Boolean)));
    const val = String(targetValue || '').trim();
    selectEl.innerHTML = '';
    clean.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      selectEl.appendChild(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = WB_CUSTOM_MODEL_OPT;
    customOpt.textContent = '自定义模型 ID…';
    selectEl.appendChild(customOpt);

    const isCustom = Boolean(val) && !clean.includes(val);
    if (isCustom) {
      selectEl.value = WB_CUSTOM_MODEL_OPT;
    } else if (val && clean.includes(val)) {
      selectEl.value = val;
    } else if (clean.length) {
      selectEl.value = clean[0];
    } else {
      selectEl.value = WB_CUSTOM_MODEL_OPT;
    }
    if (inputEl) {
      inputEl.value = selectEl.value === WB_CUSTOM_MODEL_OPT ? val : selectEl.value;
      inputEl.hidden = selectEl.value !== WB_CUSTOM_MODEL_OPT;
    }
  }

  function currentBrainModelValue(selectEl, inputEl) {
    if (selectEl && selectEl.value && selectEl.value !== WB_CUSTOM_MODEL_OPT) {
      return String(selectEl.value).trim();
    }
    return String(inputEl?.value || '').trim();
  }

  function setBrainStatusText(el, text, tone = '') {
    if (!el) return;
    el.textContent = String(text || '');
    el.className = `wb-brain-status${tone ? ` ${tone}` : ''}`;
  }

  function renderBrainDrawer({ preserveInputs = false } = {}) {
    if (!els.brainPopover) return;
    const settings = state.brainSettings || {};
    const api = state.companionApi || {};
    const dualMode = String(settings.dual_mode || api.dual_mode || 'dual');

    if (els.brainDualSeg) {
      els.brainDualSeg.querySelectorAll('button[data-dual]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.dual === dualMode);
        btn.disabled = state.brainBusy;
      });
    }
    if (els.brainFastSection) {
      els.brainFastSection.hidden = dualMode === 'deep_only';
    }
    if (els.brainSlowSection) {
      els.brainSlowSection.hidden = dualMode === 'fast_only';
    }

    // 快脑区域
    const fastMode = state.brainFastEditing
      ? 'custom'
      : String(settings.fast_mode || api.fast_mode || 'auto');
    if (els.brainFastModeSeg) {
      els.brainFastModeSeg.querySelectorAll('button[data-fast-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.fastMode === fastMode);
        btn.disabled = state.brainBusy;
      });
    }
    if (els.brainFastAutoNote) {
      els.brainFastAutoNote.hidden = fastMode === 'custom';
      const fb = api.fast_brain || {};
      if (fb.ready && fb.model) {
        const prov = fb.provider_label ? `${fb.provider_label} · ` : '';
        els.brainFastAutoNote.textContent = `当前自动：${prov}${fb.model}（${fb.mode_label || '极速档'}）`;
      } else {
        els.brainFastAutoNote.textContent = '自动优先使用已配置的极速看图模型，或同引擎低思考档';
      }
    }
    if (els.brainFastCustomBox) {
      els.brainFastCustomBox.hidden = fastMode !== 'custom';
      const engines = Array.isArray(state.brainEngines) ? state.brainEngines : [];
      if (els.brainFastProvider && engines.length) {
        const prevProv = preserveInputs ? els.brainFastProvider.value : '';
        const targetProv = (prevProv && engines.some((e) => e.provider === prevProv))
          ? prevProv
          : (settings.fast_provider && engines.some((e) => e.provider === settings.fast_provider))
            ? settings.fast_provider
            : ((engines.find((e) => e.configured) || engines[0])?.provider || '');
        els.brainFastProvider.innerHTML = '';
        engines.forEach((eng) => {
          const opt = document.createElement('option');
          opt.value = eng.provider;
          opt.textContent = `${eng.label}${eng.configured ? '' : '（未填密钥）'}`;
          els.brainFastProvider.appendChild(opt);
        });
        els.brainFastProvider.value = targetProv;
        els.brainFastProvider.disabled = state.brainBusy;

        const selectedEng = engines.find((e) => e.provider === targetProv);
        if (!preserveInputs) {
          const savedModel = settings.fast_provider === targetProv ? (settings.fast_model || '') : '';
          fillBrainModelSelect(
            els.brainFastModelSelect,
            els.brainFastModel,
            selectedEng?.models || [],
            savedModel || selectedEng?.models?.[0] || '',
          );
        }
        if (els.brainFastModelSelect) els.brainFastModelSelect.disabled = state.brainBusy;
        if (els.brainFastModel) els.brainFastModel.disabled = state.brainBusy;
        if (selectedEng && !selectedEng.configured) {
          setBrainStatusText(els.brainFastStatus, '该服务商还没填密钥，请先点下方去填写', 'is-error');
        } else if (!preserveInputs) {
          const fb = api.fast_brain || {};
          if (settings.fast_mode === 'custom' && fb.ready && fb.model) {
            setBrainStatusText(els.brainFastStatus, `当前：${fb.model}`, 'is-ok');
          } else {
            setBrainStatusText(els.brainFastStatus, '');
          }
        }
        if (els.brainFastSaveBtn) {
          els.brainFastSaveBtn.disabled = state.brainBusy || Boolean(selectedEng && !selectedEng.configured);
        }
        if (els.brainFastTestBtn) {
          els.brainFastTestBtn.disabled = state.brainBusy || Boolean(selectedEng && !selectedEng.configured);
        }
      }
    }

    // 慢脑区域
    const intakeEngines = Array.isArray(state.intakeEngines) ? state.intakeEngines : [];
    const intakeCfg = state.intakeConfig;
    if (els.brainSlowProvider && intakeEngines.length) {
      const prevSlowProv = preserveInputs ? els.brainSlowProvider.value : '';
      const targetSlowProv = (prevSlowProv && intakeEngines.some((e) => e.provider === prevSlowProv))
        ? prevSlowProv
        : (intakeCfg?.provider && intakeEngines.some((e) => e.provider === intakeCfg.provider))
          ? intakeCfg.provider
          : (intakeEngines[0]?.provider || '');
      els.brainSlowProvider.innerHTML = '';
      intakeEngines.forEach((eng) => {
        const opt = document.createElement('option');
        opt.value = eng.provider;
        opt.textContent = `${eng.label}${eng.available || eng.provider === intakeCfg?.provider ? '' : '（缺少 Key）'}`;
        els.brainSlowProvider.appendChild(opt);
      });
      els.brainSlowProvider.value = targetSlowProv;
      els.brainSlowProvider.disabled = state.brainBusy;

      const selectedSlowEng = intakeEngines.find((e) => e.provider === targetSlowProv);
      const modelChoices = state.intakeModels?.[targetSlowProv] || selectedSlowEng?.models || [];
      if (!preserveInputs) {
        const targetSlowModel = (intakeCfg && intakeCfg.provider === targetSlowProv)
          ? (intakeCfg.model || '')
          : (selectedSlowEng?.default_model || modelChoices[0] || '');
        fillBrainModelSelect(els.brainSlowModelSelect, els.brainSlowModel, modelChoices, targetSlowModel);
      }
      if (els.brainSlowModelSelect) els.brainSlowModelSelect.disabled = state.brainBusy;
      if (els.brainSlowModel) els.brainSlowModel.disabled = state.brainBusy;
      const currentModel = currentBrainModelValue(els.brainSlowModelSelect, els.brainSlowModel);
      const sameAsSaved = Boolean(
        intakeCfg && intakeCfg.provider === targetSlowProv && currentModel === String(intakeCfg.model || '').trim(),
      );
      const hasKey = Boolean(selectedSlowEng ? selectedSlowEng.available : intakeCfg?.key_configured);
      const usingFallback = sameAsSaved && api.deep_brain?.ready &&
        (api.deep_brain.provider !== targetSlowProv || api.deep_brain.model !== currentModel);
      if (els.brainSlowBadge) {
        if (!intakeCfg) {
          els.brainSlowBadge.textContent = '读取中…';
          els.brainSlowBadge.className = 'wb-brain-badge';
        } else if (!hasKey) {
          els.brainSlowBadge.textContent = '缺 Key';
          els.brainSlowBadge.className = 'wb-brain-badge is-error';
        } else if (usingFallback) {
          els.brainSlowBadge.textContent = '实际使用其他模型';
          els.brainSlowBadge.className = 'wb-brain-badge is-error';
        } else if (sameAsSaved && intakeCfg.ready) {
          els.brainSlowBadge.textContent = '已测通';
          els.brainSlowBadge.className = 'wb-brain-badge is-ok';
        } else if (sameAsSaved) {
          els.brainSlowBadge.textContent = '已保存';
          els.brainSlowBadge.className = 'wb-brain-badge is-ok';
        } else {
          els.brainSlowBadge.textContent = '未保存';
          els.brainSlowBadge.className = 'wb-brain-badge';
        }
      }
      if (!preserveInputs) {
        if (!hasKey) {
          setBrainStatusText(els.brainSlowStatus, '这个引擎还没填密钥，请先点下方填写', 'is-error');
        } else if (usingFallback) {
          setBrainStatusText(els.brainSlowStatus, `实际使用 ${api.deep_brain.model}`, 'is-error');
        } else if (sameAsSaved && intakeCfg?.ready) {
          setBrainStatusText(els.brainSlowStatus, `已就绪 · ${intakeCfg.resolved_model || intakeCfg.model}`, 'is-ok');
        } else if (sameAsSaved) {
          setBrainStatusText(els.brainSlowStatus, `当前：${intakeCfg.model}（可随时测速）`, 'is-ok');
        } else {
          setBrainStatusText(els.brainSlowStatus, '选择模型后自动保存');
        }
      }
      if (els.brainSlowTestBtn) {
        els.brainSlowTestBtn.disabled = state.brainBusy || !hasKey;
      }
    } else if (els.brainSlowBadge) {
      els.brainSlowBadge.textContent = api.deep_brain?.ready ? '已测通' : '读取中…';
      els.brainSlowBadge.className = `wb-brain-badge${api.deep_brain?.ready ? ' is-ok' : ''}`;
    }
  }

  async function loadBrainDrawerData() {
    const [compRes, intakeRes] = await Promise.allSettled([
      apiJson('/api/whiteboards/companion/settings'),
      apiJson('/api/intake-agent/config'),
    ]);
    if (compRes.status === 'fulfilled' && compRes.value) {
      state.brainSettings = compRes.value.settings || state.brainSettings;
      state.brainEngines = Array.isArray(compRes.value.engines) ? compRes.value.engines : state.brainEngines;
      if (compRes.value.status) {
        state.companionApi = compRes.value.status;
        syncBrainPillUI();
      }
    }
    if (intakeRes.status === 'fulfilled' && intakeRes.value) {
      state.intakeConfig = intakeRes.value.config || state.intakeConfig;
      state.intakeEngines = Array.isArray(intakeRes.value.engines) ? intakeRes.value.engines : state.intakeEngines;
      state.intakeModels = intakeRes.value.models || state.intakeModels;
    }
    renderBrainDrawer({ preserveInputs: false });
  }

  function toggleBrainDrawer(forceOpen) {
    if (!els.brainPopover || !els.brainBtn) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.brainPopover.hidden;
    if (willOpen) {
      toggleAvatarPopover(false);
    } else {
      state.brainFastEditing = false;
    }
    els.brainPopover.hidden = !willOpen;
    els.brainBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      syncWhiteboardSettingsLinks();
      renderBrainDrawer({ preserveInputs: false });
      void loadBrainDrawerData();
    }
  }

  async function selectBrainDualMode(dualMode) {
    if (state.brainBusy || !['dual', 'fast_only', 'deep_only'].includes(dualMode)) return;
    state.brainBusy = true;
    renderBrainDrawer({ preserveInputs: true });
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({ dual_mode: dualMode }),
      });
      if (data.settings) state.brainSettings = data.settings;
      if (data.status) applyCompanionStatusUI(data.status);
      const label = dualMode === 'fast_only' ? '仅快脑' : dualMode === 'deep_only' ? '仅慢脑' : '双脑协作';
      showToast(`已切换为${label}`, 'success', 2000);
    } catch (err) {
      showToast(err.message || '切换快慢脑模式失败', 'error', 3000);
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: false });
    }
  }

  async function selectBrainFastMode(fastMode) {
    if (state.brainBusy) return;
    if (fastMode === 'custom') {
      state.brainFastEditing = true;
      renderBrainDrawer({ preserveInputs: false });
      if (els.brainFastModel) els.brainFastModel.focus();
      return;
    }
    if (fastMode !== 'auto') return;
    state.brainFastEditing = false;
    state.brainBusy = true;
    renderBrainDrawer({ preserveInputs: true });
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({ fast_mode: 'auto' }),
      });
      if (data.settings) state.brainSettings = data.settings;
      if (data.status) applyCompanionStatusUI(data.status);
      showToast('快脑已切回自动极速档', 'success', 2000);
    } catch (err) {
      showToast(err.message || '切换快脑模式失败', 'error', 3000);
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: false });
    }
  }

  async function saveBrainFastCustom() {
    if (state.brainBusy) return;
    const provider = String(els.brainFastProvider?.value || '').trim();
    const model = currentBrainModelValue(els.brainFastModelSelect, els.brainFastModel);
    if (!provider || !model) {
      setBrainStatusText(els.brainFastStatus, '请选择服务商并填写模型 ID', 'is-error');
      return;
    }
    state.brainBusy = true;
    setBrainStatusText(els.brainFastStatus, '正在应用快脑…');
    renderBrainDrawer({ preserveInputs: true });
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({
          fast_mode: 'custom',
          fast_provider: provider,
          fast_model: model,
        }),
      });
      state.brainFastEditing = false;
      if (data.settings) state.brainSettings = data.settings;
      if (data.status) applyCompanionStatusUI(data.status);
      setBrainStatusText(els.brainFastStatus, `已应用 · ${model}`, 'is-ok');
      showToast(`快脑已切换为 ${model}`, 'success', 2200);
    } catch (err) {
      setBrainStatusText(els.brainFastStatus, err.message || '保存快脑失败', 'is-error');
      showToast(err.message || '保存快脑失败', 'error', 3000);
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: true });
    }
  }

  async function saveBrainSlowModel({ silent = false } = {}) {
    if (state.brainBusy) return false;
    const provider = String(els.brainSlowProvider?.value || '').trim();
    const model = currentBrainModelValue(els.brainSlowModelSelect, els.brainSlowModel);
    if (!provider || !model) {
      setBrainStatusText(els.brainSlowStatus, '请选择服务商并填写慢脑模型 ID', 'is-error');
      return false;
    }
    state.brainBusy = true;
    setBrainStatusText(els.brainSlowStatus, '正在保存慢脑…');
    renderBrainDrawer({ preserveInputs: true });
    try {
      const payload = await apiJson('/api/intake-agent/config', {
        method: 'POST',
        body: JSON.stringify({ action: 'save', provider, model }),
      });
      state.intakeConfig = payload.config || state.intakeConfig;
      state.intakeEngines = Array.isArray(payload.engines) ? payload.engines : state.intakeEngines;
      state.intakeModels = payload.models || state.intakeModels;
      await refreshCompanionApiStatus();
      setBrainStatusText(els.brainSlowStatus, `已切换 · ${model}`, 'is-ok');
      if (!silent) showToast(`慢脑已切换为 ${model}`, 'success', 2000);
      return true;
    } catch (err) {
      setBrainStatusText(els.brainSlowStatus, err.message || '保存慢脑失败', 'is-error');
      showToast(err.message || '保存慢脑失败', 'error', 3000);
      return false;
    } finally {
      state.brainBusy = false;
      renderBrainDrawer({ preserveInputs: true });
    }
  }

  async function testBrainModelNonBlocking(role) {
    const isSlow = role === 'slow';
    const provider = String((isSlow ? els.brainSlowProvider : els.brainFastProvider)?.value || '').trim();
    const model = currentBrainModelValue(
      isSlow ? els.brainSlowModelSelect : els.brainFastModelSelect,
      isSlow ? els.brainSlowModel : els.brainFastModel,
    );
    const statusEl = isSlow ? els.brainSlowStatus : els.brainFastStatus;
    if (!provider || !model) {
      setBrainStatusText(statusEl, '请先选择服务商与模型 ID', 'is-error');
      return;
    }
    setBrainStatusText(statusEl, '正在测试连通性…');
    try {
      const res = await apiJson('/api/whiteboards/companion/test', {
        method: 'POST',
        body: JSON.stringify({ provider, model, role: isSlow ? 'slow' : 'fast' }),
      });
      if (res.ok) {
        setBrainStatusText(statusEl, res.message || `测通 · ${res.latency_ms ?? 0}ms`, 'is-ok');
      } else {
        setBrainStatusText(statusEl, res.error || '探测未通过（不影响使用）', 'is-warn');
      }
    } catch (err) {
      setBrainStatusText(statusEl, `${err.message || '测试异常'}（不影响使用）`, 'is-warn');
    }
  }

  async function saveAndTestBrainSlow() {
    if (state.brainBusy) return;
    const saved = await saveBrainSlowModel({ silent: true });
    if (saved) await testBrainModelNonBlocking('slow');
  }

  function loadDynamicScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`脚本加载失败：${src}`));
      document.head.append(script);
    });
  }

  async function handleCompanionHotInstalled() {
    const bust = Date.now();
    const prevTel = state.monitor && typeof state.monitor.telemetry === 'function'
      ? state.monitor.telemetry(Date.now())
      : null;
    const preservedStrokes = Number(prevTel?.stroke_count ?? state.board?.stroke_count ?? 0);
    try {
      await loadDynamicScript(`/whiteboard-companion.js?v=${bust}`);
      await loadDynamicScript(`/whiteboard-stickers.js?v=${bust}`);
    } catch (_) {
      /* fallback: still attempt status refresh */
    }
    if (window.WhiteboardCompanion?.createCompanionMonitor) {
      state.monitor = window.WhiteboardCompanion.createCompanionMonitor();
      state.monitor.reset?.(Date.now(), preservedStrokes);
    }
    if (window.TugPlugins?.loadActive) {
      await window.TugPlugins.loadActive({ force: true }).catch(() => null);
    }
    await refreshCompanionApiStatus();
    if (state.companionPluginActive) {
      setCompanionMode(readPref(STORAGE_KEYS.companionMode, 'manual'));
      toggleCompanionPanel(true, { persist: true });
      if (state.board) {
        scheduleSilentPrethink(state.board);
        scheduleBoardGreeting(state.board);
      }
    }
  }

  function applyCompanionPluginAvailability(isActive) {
    const active = Boolean(isActive);
    const wasActive = state.companionPluginActive;
    state.companionPluginActive = active;

    if (els.toggleCompanionBtn) els.toggleCompanionBtn.hidden = !active;
    if (els.companionDivider) els.companionDivider.hidden = !active;

    if (!active) {
      stopAutoObservation();
      state.companionOpen = false;
      if (els.companionPanel) els.companionPanel.hidden = true;
      if (els.resizer) els.resizer.hidden = true;
      if (els.discoverySlot && window.TugPlugins?.renderDiscoveryPrompt) {
        window.TugPlugins.renderDiscoveryPrompt({
          pluginId: 'tiyouju-companion',
          container: els.discoverySlot,
          onInstalled: () => {
            void handleCompanionHotInstalled();
          },
        });
      }
      requestAnimationFrame(() => repositionSpatialPins());
      return;
    }

    if (els.discoverySlot) {
      els.discoverySlot.replaceChildren();
      els.discoverySlot.hidden = true;
    }
    if (!wasActive) {
      const wantOpen = readPref(STORAGE_KEYS.companionOpen, '1') !== '0';
      toggleCompanionPanel(wantOpen, { persist: false });
    }
  }

  function applyCompanionStatusUI(data) {
    state.companionApi = data || state.companionApi;
    const installed = !(data?.engine_installed === false);
    applyCompanionPluginAvailability(installed);
    if (!installed) {
      return;
    }
    syncPersonaUI();
    syncAvatarUI();
    syncBrainPillUI();
    if (els.monitorLink) {
      els.monitorLink.hidden = !data?.monitor_enabled;
    }
    if (els.askAttachTeachBtn) {
      els.askAttachTeachBtn.hidden = !isCompanionStickersEnabled();
    }
    if (state.tutorRoute !== 'codex' && (!data?.api_ready || !data?.vision_ready)) {
      els.apiNotice.hidden = false;
      els.apiNoticeText.textContent = data?.api_ready ? '当前模型不支持看图' : '未配伴学模型';
      els.apiNotice.title = data?.reason || '请在「设置 → API 配置」或伴学插件设置中配置看图模型';
    } else {
      els.apiNotice.hidden = true;
    }
    renderCompanionFeed();
  }

  async function refreshCompanionApiStatus() {
    const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
    try {
      if (window.TugPlugins?.loadActive) {
        const snap = await window.TugPlugins.loadActive({ force: true }).catch(() => null);
        const compInfo = snap?.plugins?.['tiyouju-companion'];
        if (compInfo && (!compInfo.enabled || !compInfo.installed)) {
          applyCompanionStatusUI({ engine_installed: false });
          return;
        }
      }
      const data = await apiJson('/api/whiteboards/companion/status');
      applyCompanionStatusUI(data);
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (prevStageW > 0 && nextStageW > 0 && Math.abs(nextStageW - prevStageW) > 12) {
        requestAnimationFrame(() => reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW }));
      }
      if (state.board && state.companionPluginActive) {
        scheduleSilentPrethink(state.board);
        scheduleBoardGreeting(state.board);
      }
    } catch (_) {
      applyCompanionPluginAvailability(false);
    }
  }

  let _companionSettingsLoadPromise = null;
  function ensureCompanionPluginSettingsLoaded(opts = {}) {
    if (window.TugPlugins && typeof window.TugPlugins.ensureCompanionSettingsLoaded === 'function') {
      return window.TugPlugins.ensureCompanionSettingsLoaded(opts);
    }
    const existing = window.CompanionPluginSettings;
    if (!opts.forceReload && existing && !existing.__stub && typeof existing.openModal === 'function') {
      return Promise.resolve(existing);
    }
    if (!opts.forceReload && _companionSettingsLoadPromise) return _companionSettingsLoadPromise;
    const bust = Date.now();
    let cssLink = document.getElementById('tugCompanionSettingsCss');
    if (!cssLink) {
      cssLink = document.createElement('link');
      cssLink.id = 'tugCompanionSettingsCss';
      cssLink.rel = 'stylesheet';
      document.head.appendChild(cssLink);
    }
    cssLink.href = `/static/companion-plugin-settings.css?v=${bust}`;
    _companionSettingsLoadPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = `/static/companion-plugin-settings.js?v=${bust}`;
      script.async = true;
      script.onload = () => {
        const mod = window.CompanionPluginSettings || null;
        if (!mod || mod.__stub) _companionSettingsLoadPromise = null;
        resolve(mod);
      };
      script.onerror = () => {
        _companionSettingsLoadPromise = null;
        resolve(null);
      };
      document.head.appendChild(script);
    });
    return _companionSettingsLoadPromise;
  }

  function clearGesturePending() {
    const g = state.gestureTracker;
    if (!g) return;
    clearTimeout(g.pendingTimer);
    g.pendingTimer = null;
    clearTimeout(g.askChipTimer);
    g.askChipTimer = null;
    if (g.askChipEl) {
      g.askChipEl.remove();
      g.askChipEl = null;
    }
    g.lastStroke = null;
    g.points = [];
    g.pointerId = null;
  }

  function clearManualGestureChip() {
    const g = state.gestureTracker;
    if (!g) return;
    clearTimeout(g.askChipTimer);
    g.askChipTimer = null;
    if (g.askChipEl) {
      g.askChipEl.remove();
      g.askChipEl = null;
    }
  }

  function showGestureRipple(screenX, screenY) {
    if (!els.pinLayer) return;
    const ring = document.createElement('div');
    ring.className = 'wb-gesture-ripple';
    ring.style.left = `${Math.round(screenX)}px`;
    ring.style.top = `${Math.round(screenY)}px`;
    els.pinLayer.appendChild(ring);
    setTimeout(() => ring.remove(), 1200);
  }

  function showManualGestureAskChip(screenX, screenY, gesture) {
    if (!els.pinLayer) return;
    clearManualGestureChip();
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wb-gesture-ask-chip';
    chip.style.left = `${Math.round(Math.max(76, Math.min((els.canvasStage?.clientWidth || 800) - 76, screenX)))}px`;
    chip.style.top = `${Math.round(Math.max(92, screenY))}px`;
    chip.innerHTML = '<span>?</span><span>问伴学这里</span>';
    chip.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    chip.addEventListener('click', (evt) => {
      evt.stopPropagation();
      clearManualGestureChip();
      toggleCompanionPanel(true);
      void requestCompanionCheck({ trigger: 'gesture_question', hintLevel: 1, gesture });
    });
    els.pinLayer.appendChild(chip);
    state.gestureTracker.askChipEl = chip;
    state.gestureTracker.askChipTimer = setTimeout(() => clearManualGestureChip(), 8500);
  }

  function setupQuestionMarkGestureTracker() {
    if (!els.canvasHost || !window.WhiteboardCompanion?.analyzeStroke) return;
    const tracker = state.gestureTracker;
    const getRelPos = (evt) => {
      const rect = tracker.rect || els.canvasStage.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    els.canvasHost.addEventListener('pointerdown', (evt) => {
      clearTimeout(tracker.pendingTimer);
      tracker.pendingTimer = null;
      clearManualGestureChip();
      if (!String(state.activeTool || '').startsWith('pen-')) return;
      if (evt.pointerType === 'mouse' && evt.button !== 0) return;
      tracker.rect = els.canvasStage.getBoundingClientRect();
      tracker.pointerId = evt.pointerId;
      tracker.startedAt = Date.now();
      tracker.lastMoveAt = tracker.startedAt;
      tracker.pauseCount = 0;
      tracker.points = [getRelPos(evt)];
    }, { passive: true });

    els.canvasHost.addEventListener('pointermove', (evt) => {
      if (tracker.pointerId === null || evt.pointerId !== tracker.pointerId) return;
      const nowMove = Date.now();
      if (tracker.lastMoveAt && nowMove - tracker.lastMoveAt >= 480) {
        tracker.pauseCount = (tracker.pauseCount || 0) + 1;
      }
      tracker.lastMoveAt = nowMove;
      const pt = getRelPos(evt);
      const prev = tracker.points[tracker.points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 3) {
        tracker.points.push(pt);
        if (tracker.points.length > 240) tracker.points.shift();
      }
    }, { passive: true });

    const finishStroke = (evt) => {
      if (tracker.pointerId === null || evt.pointerId !== tracker.pointerId) return;
      const pt = getRelPos(evt);
      tracker.points.push(pt);
      const points = tracker.points;
      const startedAt = tracker.startedAt || Date.now();
      const pauseCount = tracker.pauseCount || 0;
      tracker.pointerId = null;
      tracker.points = [];
      tracker.rect = null;

      const now = Date.now();
      if (now - (state.lastConsumedInkAt || 0) < 420) return;
      if (!window.WhiteboardCompanion || typeof window.WhiteboardCompanion.analyzeStroke !== 'function') return;
      const analyzed = window.WhiteboardCompanion.analyzeStroke(points, now);
      if (!analyzed) return;
      const durationMs = Math.max(1, now - startedAt);
      const avgSpeed = (analyzed.pathLen / durationMs) * 1000;
      state.lastStrokeKinematics = {
        startedAt,
        endedAt: now,
        durationMs,
        pathLen: analyzed.pathLen,
        avgSpeed,
        pauseCount,
        hesitant: Boolean(pauseCount >= 1 || (durationMs >= 1600 && avgSpeed < 95 && analyzed.pathLen >= 24)),
      };

      const detected = window.WhiteboardCompanion.detectQuestionMarkGesture(tracker.lastStroke, analyzed);
      if (detected) {
        tracker.lastStroke = null;
        const stageW = els.canvasStage.clientWidth || 1000;
        const stageH = els.canvasStage.clientHeight || 600;
        const normX = Math.round(Math.max(24, Math.min(976, (detected.centerX / stageW) * 1000)));
        const normY = Math.round(Math.max(24, Math.min(976, (detected.centerY / stageH) * 1000)));
        const gesture = { kind: 'question_mark', x: normX, y: normY };

        showGestureRipple(detected.centerX, detected.centerY);

        const isAutoMode = Boolean(state.monitor && state.monitor.getMode() === 'restrained');
        const hasAnyBrain = Boolean(state.companionApi.api_ready || state.companionApi.fast_brain?.ready);
        if (state.tutorRoute === 'native' && canObserveBoard() && isAutoMode && hasAnyBrain && now - tracker.lastTriggeredAt >= 4000) {
          if (els.rhythmPhase) els.rhythmPhase.textContent = '收到你的小问号…';
          clearTimeout(tracker.pendingTimer);
          tracker.pendingTimer = setTimeout(() => {
            tracker.pendingTimer = null;
            if (!canObserveBoard() || state.tutorRoute !== 'native') return;
            tracker.lastTriggeredAt = Date.now();
            toggleCompanionPanel(true);
            void requestCompanionCheck({ trigger: 'gesture_question', hintLevel: 1, gesture });
          }, 850);
        } else {
          showManualGestureAskChip(detected.centerX, detected.centerY, gesture);
        }
        return;
      }
      tracker.lastStroke = analyzed;
    };

    els.canvasHost.addEventListener('pointerup', finishStroke, { passive: true });
    els.canvasHost.addEventListener('pointercancel', () => {
      tracker.pointerId = null;
      tracker.points = [];
      tracker.rect = null;
    }, { passive: true });
    window.addEventListener('resize', () => { tracker.rect = null; }, { passive: true });
  }

  function buddyAvatarMarkup(size = 26) {
    const info = activeAvatarInfo();
    if (info.url) {
      const presetAttr = info.presetKey ? ` data-avatar-preset="${escapeHtml(info.presetKey)}"` : '';
      return `<img class="wb-avatar-img" src="${escapeHtml(info.url)}"${presetAttr} width="${size}" height="${size}" alt="" aria-hidden="true">`;
    }
    return [
      `<svg class="wb-buddy-svg" viewBox="0 0 48 48" width="${size}" height="${size}" fill="none" aria-hidden="true">`,
      '  <path class="wb-buddy-stem" d="M24 13.5C24 9.5 25.8 7 27.6 5.8" stroke="#166534" stroke-width="2.4" stroke-linecap="round"/>',
      '  <path class="wb-buddy-leaf" d="M25.6 10.6C27.2 4.6 34.4 3.4 37.8 6.8C35.8 11.4 30.2 13.2 25.6 10.6Z" fill="#22B573"/>',
      '  <path d="M27.4 9.8C30 8.6 32.8 7.7 35.4 7.2" stroke="#D1FAE5" stroke-width="1.2" stroke-linecap="round"/>',
      '  <circle class="wb-buddy-body" cx="24" cy="27.5" r="15.8" fill="#FF842D"/>',
      '  <ellipse cx="18.2" cy="19.6" rx="5.2" ry="2.7" transform="rotate(-24 18.2 19.6)" fill="#FFF4E6" opacity="0.52"/>',
      '  <ellipse cx="15.2" cy="29.8" rx="2.7" ry="1.6" fill="#FF5A36" opacity="0.34"/>',
      '  <ellipse cx="32.8" cy="29.8" rx="2.7" ry="1.6" fill="#FF5A36" opacity="0.34"/>',
      '  <g class="wb-buddy-eyes">',
      '    <rect x="17.3" y="23.8" width="3.1" height="4.4" rx="1.55" fill="#2C1A0E"/>',
      '    <rect x="27.6" y="23.8" width="3.1" height="4.4" rx="1.55" fill="#2C1A0E"/>',
      '    <circle cx="18.3" cy="25.0" r="0.75" fill="#FFFFFF"/>',
      '    <circle cx="28.6" cy="25.0" r="0.75" fill="#FFFFFF"/>',
      '  </g>',
      '  <g class="wb-buddy-glasses">',
      '    <circle cx="18.9" cy="26.0" r="4.1" stroke="#3F2A1D" stroke-width="1.4" fill="rgba(255,255,255,0.18)"/>',
      '    <circle cx="29.1" cy="26.0" r="4.1" stroke="#3F2A1D" stroke-width="1.4" fill="rgba(255,255,255,0.18)"/>',
      '    <path d="M23.0 26.0H25.0" stroke="#3F2A1D" stroke-width="1.4"/>',
      '  </g>',
      '  <path class="wb-buddy-mouth" d="M21.0 31.3Q24 33.9 27.0 31.3" stroke="#2C1A0E" stroke-width="1.8" stroke-linecap="round"/>',
      '</svg>',
    ].join('');
  }

  function wrapWithBuddyAvatar(contentNode, { thinking = false, continuation = false } = {}) {
    const row = document.createElement('div');
    row.className = `wb-tip-row${thinking ? ' is-thinking' : ''}${continuation ? ' is-followup' : ''}`;
    const avatar = document.createElement('div');
    avatar.className = `wb-mini-avatar${continuation ? ' is-spacer' : ''}`;
    avatar.setAttribute('aria-hidden', 'true');
    if (!continuation) {
      avatar.innerHTML = buddyAvatarMarkup(24);
    }
    row.append(avatar, contentNode);
    return row;
  }

  function renderCompanionFeed() {
    const feed = els.companionFeed;
    if (!feed) return;
    const visibleTips = state.companionTips.filter((t) => !t.dismissed);
    feed.innerHTML = '';

    if (visibleTips.length === 0 && !state.solutionRevealed && !state.pendingUser) {
      const card = document.createElement('div');
      card.id = 'wbCalmEmpty';
      card.className = 'wb-calm-card';
      const isAutoMode = Boolean(state.monitor && state.monitor.getMode() === 'restrained');
      const pCopy = TEACHER_COPY;
      const subText = isAutoMode ? pCopy.calmAuto : pCopy.calmManual;
      card.innerHTML = [
        `<div class="wb-calm-mascot" aria-hidden="true">${buddyAvatarMarkup(58)}</div>`,
        `<div class="wb-calm-title">${escapeHtml(pCopy.calmTitle)}</div>`,
        `<div id="wbCalmSub" class="wb-calm-sub">${escapeHtml(subText)}</div>`,
      ].join('');
      const starters = document.createElement('div');
      starters.className = 'wb-starter-pills';
      const s1 = document.createElement('button');
      s1.type = 'button';
      s1.className = 'wb-starter-pill';
      s1.textContent = '这题从哪下手？';
      s1.addEventListener('click', () => {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 1 });
      });
      const s2 = document.createElement('button');
      s2.type = 'button';
      s2.className = 'wb-starter-pill is-sage';
      s2.textContent = '先看一眼画布';
      s2.addEventListener('click', () => {
        void requestCompanionCheck({ trigger: 'manual_check', hintLevel: 1 });
      });
      starters.append(s1, s2);
      card.appendChild(starters);
      feed.appendChild(card);
      return;
    }

    visibleTips.forEach((tip, tipIdx) => {
      const isLatestTip = tipIdx === visibleTips.length - 1;
      if (tip.user_message || tip.user_image_url) {
        const userBubble = document.createElement('div');
        userBubble.className = `wb-msg-user${tip.user_image_url ? ' has-image' : ''}`;
        if (tip.quoted_text) {
          const qBtn = document.createElement('button');
          qBtn.type = 'button';
          qBtn.className = 'wb-msg-quote';
          qBtn.textContent = `引用：${String(tip.quoted_text).slice(0, 80)}`;
          qBtn.addEventListener('click', () => scrollToQuotedTip(tip.quoted_tip_id));
          userBubble.appendChild(qBtn);
        }
        if (tip.user_image_url) {
          const uImg = document.createElement('img');
          uImg.className = 'wb-msg-user-img';
          uImg.src = String(tip.user_image_url);
          uImg.alt = '我发送的图片';
          uImg.loading = 'lazy';
          userBubble.appendChild(uImg);
        }
        if (tip.user_message) {
          const uText = document.createElement('span');
          uText.textContent = tip.user_message;
          userBubble.appendChild(uText);
        }
        feed.appendChild(userBubble);
      }

      const card = document.createElement('article');
      const isCelebrate = tip.action === 'celebrate_wrap' || tip.status === 'completed';
      const statusCls = isCelebrate
        ? 'is-celebrate'
        : tip.status === 'minor_slip'
          ? 'is-minor_slip'
          : tip.urgency === 'nudge'
            ? 'is-nudge'
            : '';
      const isContinuation = Boolean(
        tip.is_followup && !tip.user_message && !tip.user_image_url && tipIdx > 0,
      );
      card.className = `wb-tip-card ${statusCls}${tip.collapsed ? ' is-collapsed' : ''}${tip.streaming ? ' is-streaming' : ''}${isContinuation ? ' is-followup' : ''}`;
      card.dataset.tipId = tip.id;

      if (tip.collapsed) {
        const row = document.createElement('div');
        row.className = 'wb-tip-collapsed-row';
        const preview = document.createElement('span');
        preview.className = 'wb-tip-collapsed-text';
        renderMathText(preview, tip.headline || '有个小想法，要听听吗？');
        row.appendChild(preview);
        card.appendChild(row);

        const actions = document.createElement('div');
        actions.className = 'wb-tip-actions';
        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        expandBtn.className = 'wb-inline-chip is-primary';
        expandBtn.dataset.wbTipAction = 'primary';
        expandBtn.setAttribute('aria-keyshortcuts', 'Q');
        expandBtn.title = '快捷键：Q';
        expandBtn.textContent = '听听看';
        const expandKbd = document.createElement('kbd');
        expandKbd.className = 'wb-chip-kbd';
        expandKbd.setAttribute('aria-hidden', 'true');
        expandKbd.textContent = 'Q';
        expandBtn.appendChild(expandKbd);
        expandBtn.addEventListener('click', () => {
          tip.collapsed = false;
          state.unansweredAutoTips = 0;
          state.lastUserActivityAt = Date.now();
          renderCompanionFeed();
          updateRhythmUI();
        });
        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'wb-inline-chip is-quiet';
        dismissBtn.dataset.wbTipAction = 'later';
        dismissBtn.setAttribute('aria-keyshortcuts', 'W');
        dismissBtn.title = '快捷键：W';
        dismissBtn.textContent = '我再想想';
        const dismissKbd = document.createElement('kbd');
        dismissKbd.className = 'wb-chip-kbd';
        dismissKbd.setAttribute('aria-hidden', 'true');
        dismissKbd.textContent = 'W';
        dismissBtn.appendChild(dismissKbd);
        dismissBtn.addEventListener('click', () => {
          tip.dismissed = true;
          if (state.monitor) state.monitor.snooze(5 * 60_000);
        stopAutoObservation();
          renderCompanionFeed();
          updateRhythmUI();
        });
        actions.append(expandBtn, dismissBtn);
        card.appendChild(actions);
        feed.appendChild(wrapWithBuddyAvatar(card));
        return;
      }

      const body = document.createElement('div');
      body.className = 'wb-tip-body';
      const msgText = String(tip.suggestion || tip.headline || '').trim();
      const sg = document.createElement('div');
      sg.className = 'wb-stream-text';
      if (tip.streaming) {
        renderStreamingText(sg, tip.suggestion || '');
      } else {
        renderCompanionRichText(sg, msgText);
      }
      body.appendChild(sg);

      if (isCompanionStickersEnabled() && !tip.streaming && !tip.deepPending && tip.sticker && window.WhiteboardStickers) {
        const stickerEl = window.WhiteboardStickers.createStickerElement(tip.sticker);
        if (stickerEl) body.appendChild(stickerEl);
      }
      if (isCompanionStickersEnabled() && !tip.streaming && !tip.deepPending && tip.learned_sticker) {
        const ls = tip.learned_sticker;
        const pill = document.createElement('div');
        pill.className = 'wb-learned-sticker-pill';
        const emLabel = ls.emotion_label || ls.emotion || '已归类';
        pill.textContent = ls.duplicate
          ? `已认识这张表情包 · ${emLabel}`
          : `已学会表情包 · ${emLabel}`;
        body.appendChild(pill);
      }

      const lv = Number(tip.hint_level || 1);
      const actions = document.createElement('div');
      actions.className = 'wb-tip-actions';
      if (tip.streaming) {
        /* streaming in progress: hold action chips until final done */
      } else if (tip.isGreetingCheck && !tip.deepPending) {
        const helpBtn = document.createElement('button');
        helpBtn.type = 'button';
        helpBtn.className = 'wb-inline-chip is-primary';
        helpBtn.dataset.wbTipAction = 'primary';
        helpBtn.setAttribute('aria-keyshortcuts', 'Q');
        helpBtn.title = '快捷键：Q';
        helpBtn.textContent = '给点方向';
        const helpKbd = document.createElement('kbd');
        helpKbd.className = 'wb-chip-kbd';
        helpKbd.setAttribute('aria-hidden', 'true');
        helpKbd.textContent = 'Q';
        helpBtn.appendChild(helpKbd);
        helpBtn.addEventListener('click', () => {
          tip.isGreetingCheck = false;
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 1 });
        });
        const laterBtn = document.createElement('button');
        laterBtn.type = 'button';
        laterBtn.className = 'wb-inline-chip is-quiet';
        laterBtn.dataset.wbTipAction = 'later';
        laterBtn.setAttribute('aria-keyshortcuts', 'W');
        laterBtn.title = '快捷键：W';
        laterBtn.textContent = '我再想想';
        const laterKbd = document.createElement('kbd');
        laterKbd.className = 'wb-chip-kbd';
        laterKbd.setAttribute('aria-hidden', 'true');
        laterKbd.textContent = 'W';
        laterBtn.appendChild(laterKbd);
        laterBtn.addEventListener('click', () => {
          tip.isGreetingCheck = false;
          renderCompanionFeed();
        });
        actions.append(helpBtn, laterBtn);
      } else if (isCelebrate) {
        if (state.questionIndex < state.questionQueue.length - 1) {
          const nextBtn = document.createElement('button');
          nextBtn.type = 'button';
          nextBtn.className = 'wb-inline-chip';
          nextBtn.textContent = '下一题 ›';
          nextBtn.addEventListener('click', () => {
            state.questionIndex += 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          });
          actions.appendChild(nextBtn);
        }
      } else if (isLatestTip && lv < 4 && !tip.isLocalSystem && !tip.deepPending && !tip.wasGreeting && !tip.is_bridge) {
        const nextLv = Math.min(4, Math.max(lv + 1, Number(tip.next_hint_level || lv + 1)));
        const deeperBtn = document.createElement('button');
        deeperBtn.type = 'button';
        deeperBtn.className = 'wb-inline-chip is-quiet';
        deeperBtn.textContent = '再点拨一步 ›';
        deeperBtn.addEventListener('click', () => {
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: nextLv });
        });
        actions.appendChild(deeperBtn);
      }

      if (Array.isArray(tip.mappedVisualCues) && tip.mappedVisualCues.length > 0 && !tip.deepPending) {
        const cueBtn = document.createElement('button');
        cueBtn.type = 'button';
        cueBtn.className = 'wb-inline-chip';
        cueBtn.textContent = '重显指引';
        cueBtn.addEventListener('click', () => replayVisualCues(tip.mappedVisualCues));
        actions.appendChild(cueBtn);
      }
      if (tip.streaming) {
        const stopStreamBtn = document.createElement('button');
        stopStreamBtn.type = 'button';
        stopStreamBtn.className = 'wb-inline-chip is-quiet wb-stop-stream-btn';
        stopStreamBtn.textContent = '停止生成';
        stopStreamBtn.addEventListener('click', () => {
          abortPendingDeepThink({ removeStallTip: false });
          showToast('已停止生成', 'info', 2000);
        });
        actions.appendChild(stopStreamBtn);
      } else if (msgText && !tip.isLocalSystem) {
        const quoteBtn = document.createElement('button');
        quoteBtn.type = 'button';
        quoteBtn.className = 'wb-inline-chip is-quiet wb-tip-quote-btn';
        quoteBtn.textContent = '引用';
        quoteBtn.addEventListener('click', () => {
          setChatQuote(tip);
          els.askInput?.focus?.();
        });
        actions.appendChild(quoteBtn);
      }
      card.appendChild(body);
      if (actions.childElementCount > 0) card.appendChild(actions);
      feed.appendChild(
        wrapWithBuddyAvatar(card, {
          thinking: Boolean(tip.streaming),
          continuation: isContinuation,
        }),
      );
      if (tip.deepPending && !tip.streaming) {
        const thinkBubble = buildWaitingStatusBubble({
          label: tip.thinkingCaption || state.activeStageLabel || '正在核对这一步…',
          forTipId: tip.id,
        });
        feed.appendChild(wrapWithBuddyAvatar(thinkBubble, { thinking: true, continuation: true }));
      }
    });

    if (state.pendingUser) {
      // 乐观上屏：点发送的瞬间就显示用户气泡（含刚发的图片/表情包）与克制的真实阶段等待反馈
      if (state.pendingUser.text || state.pendingUser.imageUrl) {
        const pendingBubble = document.createElement('div');
        pendingBubble.className = `wb-msg-user${state.pendingUser.imageUrl ? ' has-image' : ''}`;
        if (state.pendingUser.imageUrl) {
          const pImg = document.createElement('img');
          pImg.className = 'wb-msg-user-img';
          pImg.src = state.pendingUser.imageUrl;
          pImg.alt = '待发送图片';
          pendingBubble.appendChild(pImg);
        }
        if (state.pendingUser.text) {
          const pText = document.createElement('span');
          pText.textContent = state.pendingUser.text;
          pendingBubble.appendChild(pText);
        }
        feed.appendChild(pendingBubble);
      }
      const typing = buildWaitingStatusBubble({
        label: state.activeStageLabel || '正在读取你的板书…',
      });
      feed.appendChild(wrapWithBuddyAvatar(typing, { thinking: true }));
    }

    if (state.solutionRevealed) {
      renderReferenceSolutionCard(feed);
    }

    feed.scrollTop = feed.scrollHeight;
  }

  function renderReferenceSolutionCard(feed) {
    const q = state.board && state.board.question;
    const ref = q && q.reference_solution;
    const box = document.createElement('section');
    box.className = 'wb-ref-card';
    const title = document.createElement('div');
    title.className = 'wb-ref-title';
    title.innerHTML = `<span>${escapeHtml((ref && ref.source_label) || '参考解析')}</span>`;
    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'wb-btn is-sm is-ghost';
    hideBtn.textContent = '收起';
    hideBtn.addEventListener('click', () => {
      state.solutionRevealed = false;
      renderCompanionFeed();
    });
    title.appendChild(hideBtn);
    box.appendChild(title);

    if (ref && (ref.answer || ref.analysis || (ref.figures && ref.figures.length))) {
      if (ref.answer) {
        const ans = document.createElement('div');
        ans.className = 'wb-ref-section';
        renderMathText(ans, `答案：${ref.answer}`);
        box.appendChild(ans);
      }
      if (ref.analysis) {
        const ana = document.createElement('div');
        ana.className = 'wb-ref-section';
        renderMathText(ana, ref.analysis);
        box.appendChild(ana);
      }
      if (Array.isArray(ref.figures) && ref.figures.length) {
        const figs = document.createElement('div');
        figs.className = 'wb-ref-figures';
        ref.figures.forEach((fig) => {
          if (fig && fig.url) {
            const img = document.createElement('img');
            img.src = fig.url;
            img.alt = '参考解析配图';
            figs.appendChild(img);
          }
        });
        box.appendChild(figs);
      }
    } else {
      const emptyRef = document.createElement('div');
      emptyRef.className = 'wb-ref-section';
      emptyRef.textContent = '这道题目前还没有保存参考解析。可以点击下方「Lv.3 验算」或直接向伴学助手提问。';
      box.appendChild(emptyRef);
    }
    feed.appendChild(box);
  }

  function hasBalancedInlineMath(text) {
    const str = String(text || '');
    if (!str.includes('$')) return false;
    let count = 0;
    for (let i = 0; i < str.length; i += 1) {
      if (str[i] === '\\') {
        i += 1;
        continue;
      }
      if (str[i] === '$') count += 1;
    }
    return count >= 2 && count % 2 === 0;
  }

  function renderStreamingText(container, text) {
    if (!container) return;
    const content = String(text || '');
    if (content && hasBalancedInlineMath(content)) {
      renderMathText(container, content);
    } else {
      container.textContent = content;
      container.style.whiteSpace = 'pre-wrap';
    }
    const caret = document.createElement('span');
    caret.className = 'wb-stream-caret';
    caret.setAttribute('aria-hidden', 'true');
    container.appendChild(caret);
  }

  function scheduleStreamingTipPaint(tip) {
    if (!tip) return;
    if (typeof tip.streamTarget !== 'string') {
      tip.streamTarget = String(tip.suggestion || '');
    }
    const reducedMotion = Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
    state.streamPendingTipId = tip.id;
    if (state.streamRafId) return;

    const stepFrame = () => {
      state.streamRafId = null;
      const targetId = state.streamPendingTipId;
      const activeTip = state.companionTips.find((item) => item.id === targetId);
      if (!activeTip || !activeTip.streaming || !els.companionFeed) {
        state.streamPendingTipId = '';
        return;
      }
      const target = String(activeTip.streamTarget || '');
      const current = String(activeTip.suggestion || '');
      if (current.length < target.length) {
        const remaining = target.length - current.length;
        const step = reducedMotion ? remaining : Math.max(1, Math.min(8, Math.ceil(remaining / 8)));
        activeTip.suggestion = target.slice(0, current.length + step);
      }
      const card = els.companionFeed.querySelector(`.wb-tip-card[data-tip-id="${targetId}"]`);
      const textEl = card ? card.querySelector('.wb-stream-text') : null;
      if (textEl) {
        renderStreamingText(textEl, activeTip.suggestion || '');
        els.companionFeed.scrollTop = els.companionFeed.scrollHeight;
      } else {
        renderCompanionFeed();
      }
      if ((activeTip.suggestion || '').length < target.length) {
        state.streamRafId = requestAnimationFrame(stepFrame);
      } else {
        state.streamPendingTipId = '';
        if (typeof activeTip._onStreamDrain === 'function') {
          const cb = activeTip._onStreamDrain;
          activeTip._onStreamDrain = null;
          cb();
        }
      }
    };

    state.streamRafId = requestAnimationFrame(stepFrame);
  }

  function waitForStreamReveal(tip, finalText, { maxWaitMs = 420 } = {}) {
    if (!tip || !tip.streaming) return Promise.resolve();
    const target = String(finalText || tip.streamTarget || tip.suggestion || '');
    tip.streamTarget = target;
    if ((tip.suggestion || '').length >= target.length) return Promise.resolve();
    scheduleStreamingTipPaint(tip);
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        tip._onStreamDrain = null;
        resolve();
      };
      tip._onStreamDrain = finish;
      setTimeout(finish, maxWaitMs);
    });
  }

  function collectCompanionSocialContext(nowMs, currentStrokeCount) {
    const visibleTips = Array.isArray(state.companionTips) ? state.companionTips.filter((t) => !t.dismissed) : [];
    const hasUnreadCollapsed = visibleTips.some((t) => Boolean(t.collapsed));
    const out = {
      unanswered_auto_tips: Math.max(0, Number(state.unansweredAutoTips || 0)),
      has_unread_collapsed: hasUnreadCollapsed,
    };
    if (Number(state.lastCompanionSpokenAt || 0) > 0 && nowMs >= state.lastCompanionSpokenAt) {
      out.last_spoken_age_seconds = Math.max(0, Math.floor((nowMs - state.lastCompanionSpokenAt) / 1000));
      if (state.strokesAtLastCompanionTip !== null && Number.isFinite(Number(state.strokesAtLastCompanionTip))) {
        out.strokes_since_last_tip = Math.max(
          0,
          Number(currentStrokeCount || 0) - Number(state.strokesAtLastCompanionTip),
        );
      }
    }
    return out;
  }

  function recordCompanionSpoken({ nowMs = Date.now(), strokeCount = 0, isAuto = false } = {}) {
    state.lastCompanionSpokenAt = nowMs;
    state.strokesAtLastCompanionTip = Math.max(0, Number(strokeCount || 0));
    if (isAuto) {
      state.unansweredAutoTips = Number(state.unansweredAutoTips || 0) + 1;
    } else {
      state.unansweredAutoTips = 0;
    }
  }

  let journalDB;
  function journalKey(board) {
    return board.publication_id ? 'question:' + board.publication_id : 'board:' + board.id;
  }

  function openJournalDB() {
    if (!journalDB) {
      journalDB = new Promise((resolve, reject) => {
        const req = indexedDB.open('tiyouju-study-journal', 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore('events', { autoIncrement: true });
          store.createIndex('topic', 'topic');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }).catch((err) => {
        journalDB = null;
        throw err;
      });
    }
    return journalDB;
  }

  async function addJournalEvent(board, role, text, turn = null) {
    const entry = { topic: journalKey(board), board: board.id, at: new Date().toISOString(), role, text, turn };
    const db = await openJournalDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('events', 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      const req = tx.objectStore('events').add(entry);
      req.onsuccess = () => { entry.key = req.result; };
    });
    return entry;
  }
  async function journalEvents(board) {
    const db = await openJournalDB();
    return new Promise((resolve, reject) => {
      const rows = [];
      const req = db.transaction('events').objectStore('events').index('topic').openCursor(journalKey(board));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(rows);
        rows.push({ ...cursor.value, key: cursor.primaryKey });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }


  const CODEX_BRIDGE = 'http://127.0.0.1:18768';
  const CODEX_CLIENT = 'tiyouju-whiteboard-v1';
  const CODEX_MODE_KEY = 'tiyouju_wb_tutor_v1';

  function wantsCodex(mode, trigger, message, detailed, lastBrain, codexConnected = true) {
    if (!mode || mode === 'native' || trigger.startsWith('auto_')) return false;
    if (mode === 'codex') return true;
    if (mode === 'hybrid' && codexConnected !== true) return false;
    if (trigger === 'done_check') return true;
    if (trigger !== 'user_question') return false;
    return detailed || /为什么|为啥|比较|对比|详[细解]|展开讲|没[听看]懂|反例|完整解|你.{0,5}(错了|不对)|重新核|复盘|证明|深入|等价|讲透|codex/i.test(message)
      || (lastBrain === 'codex' && /^(继续|那|可是|所以|但是|刚才|这个|这一步|上面|再|还有|怎么|能否|换个|不对)/.test(message));
  }

  async function restoreCodexTurns(board, seq, rows) {
    try {
      if (state.board?.id !== board.id || seq !== state.companionSeq) return;
      const turns = rows.filter((r) => r.board === board.id && r.turn?.brain === 'codex').slice(-12);
      if (!turns.length) return;
      const seen = new Set(state.companionTips.map(item => item.id));
      const saved = turns.filter(r => !seen.has(r.turn.id)).map((r) => ({
        ...r.turn, at: r.at, suggestion: r.text, collapsed: false, dismissed: false,
      }));
      state.companionTips = [...state.companionTips, ...saved].sort((a, b) =>
        (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
      renderCompanionFeed();
    } catch (_) { /* 记录不可用不阻断白板 */ }
  }

  async function codexHealth() {
    const status = $('wbCodexStatus');
    try {
      const resp = await fetch(CODEX_BRIDGE + '/health', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(2500),
      });
      const info = await resp.json();
      if (!resp.ok || info.app !== CODEX_CLIENT || !info.installed) throw new Error();
      state.codexConnected = true;
      status.textContent = info.busy ? '服务忙 · 刷新' : '本机已连接';
      return true;
    } catch (_) {
      state.codexConnected = false;
      status.textContent = '未连接 · 重查';
      return false;
    }
  }

  async function askCodex(board, payload, signal) {
    if (isLanDevice()) throw new Error('仅限电脑端使用 Codex');
    if (!await codexHealth()) throw new Error('未连接 Codex，请运行「题有据 · Codex 伴学」后重试。');
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const content = board.question?.content || {};
    const history = state.companionTips.filter((item) => !item.dismissed && !item.streaming &&
      !item.is_bridge && !item.collapsed && !item.trigger?.startsWith('auto_') && item.suggestion)
      .slice(-4).map((item) => ({
        student: String(item.user_message || '').slice(0, 1200),
        tutor: String(item.suggestion).slice(0, 2300),
      }));
    const data = {
      id: crypto.randomUUID(),
      action: payload.action, message: payload.message, level: payload.level, gesture: payload.gesture,
      stem: String(content.stem || '').slice(0, 7000),
      options: JSON.stringify(content.options || []).slice(0, 3500),
      history, board: payload.snapshot, closeup: payload.closeup, attachment: payload.attachment,
    };
    if (!data.board && !data.attachment && data.action !== 'user_question' && data.action !== 'explain') {
      throw new Error('未获取到板书，请检查白板后重试。');
    }
    let result;
    try {
      const resp = await fetch(CODEX_BRIDGE + '/lesson', {
        method: 'POST', credentials: 'omit', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', 'X-TYJ-Client': CODEX_CLIENT },
        body: JSON.stringify(data),
      });
      result = await resp.json();
      if (!resp.ok) throw new Error(result.error || 'Codex 核对未完成。');
    } catch (err) {
      if (err instanceof TypeError) throw new Error('本机 Codex 服务中断，请重新启动后重试。');
      throw err;
    }
    if (result.app !== CODEX_CLIENT || !result.answer?.trim()) throw new Error('Codex 未返回有效正文。');
    $('wbCodexStatus').textContent = '本机已连接';
    return { result: { should_speak: true, action: 'soft_whisper', suggestion: result.answer } };
  }

  function clearLessonRetry() {
    state.companionRetry = null;
    $('wbRetryRow').hidden = true;
    $('wbRetryText').textContent = '';
  }

  async function copyLocalText(board, row) {
    const text = '【' + row.role + '】\n' + row.text;
    const response = await fetch('/api/whiteboards/' + encodeURIComponent(board.id) + '/archive/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
      body: JSON.stringify({ kind: 'private', private: true, at: row.at,
        journal_key: String(row.at) + ':' + row.key, text }),
    });
    const data = await response.json();
    if (response.ok && data.ok !== false) return true;
    if (data.error === '笔记编号已存在') return false;
    throw new Error(data.error || '无法写入思考档案');
  }

  async function saveCodexTurn(board, turn, text) {
    try {
      const row = await addJournalEvent(board, 'Codex 详解', text, turn);
      if (state.board?.id === board.id) $('wbLegacyBtn').hidden = false;
      await copyLocalText(board, row);
    } catch (err) {
      showToast('Codex 记录未完整保存，请备份本页回答。' + err.message, 'error', 5000);
    }
  }

  async function loadLocalHistory(board) {
    $('wbLegacyBtn').hidden = true;
    $('wbLegacyDialog').close();
    try {
      const rows = await journalEvents(board);
      if (state.board !== board) return;
      $('wbLegacyBtn').hidden = rows.length === 0;
      await restoreCodexTurns(board, state.companionSeq, rows);
    } catch (_) {
      // An unavailable browser store must not block the board or suppress a manual retry.
      if (state.board === board) $('wbLegacyBtn').hidden = false;
    }
  }

  function setupTutorOptions(sendQuestion) {
    if (isLanDevice()) return;
    const route = $('wbTutorRoute');
    const saved = readPref(CODEX_MODE_KEY, 'native');
    route.value = ['codex', 'hybrid'].includes(saved) ? saved : 'native';
    function applyRoute() {
      state.tutorRoute = route.value;
      $('wbTutorSummary').textContent = route.selectedOptions[0].textContent;
      if (route.value === 'codex') stopAutoObservation();
      if (route.value !== 'native') void codexHealth();
      const api = state.companionApi || {};
      if (els.apiNotice) els.apiNotice.hidden = route.value === 'codex' || Boolean(api.api_ready && api.vision_ready);
      syncBrainPillUI();
      updateRhythmUI();
    }
    applyRoute();
    route.addEventListener('change', () => {
      writePref(CODEX_MODE_KEY, route.value);
      applyRoute();
    });
    window.addEventListener('tiyouju-tutor-route', (evt) => {
      const next = evt?.detail;
      if (!['native', 'hybrid', 'codex'].includes(next)) return;
      route.value = next;
      applyRoute();
    });
    $('wbTutorOptions').onclick = () => {
      toggleToolsPopover(false);
      $('wbTutorDialog').showModal();
      if (route.value !== 'native') void codexHealth();
    };
    $('wbCodexStatus').onclick = () => void codexHealth();
    $('wbExplain').onclick = () => {
      toggleToolsPopover(false);
      sendQuestion(true);
    };
    $('wbRetryCancel').onclick = clearLessonRetry;
    $('wbRetry').onclick = () => {
      const retry = state.companionRetry;
      clearLessonRetry();
      if (retry && retry.boardId === state.board?.id) void requestCompanionCheck(retry.options);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopAutoObservation();
    });
    $('wbLegacyClose').onclick = () => $('wbLegacyDialog').close();
    $('wbLegacyBtn').onclick = async () => {
      const board = state.board;
      if (!board) return;
      const dialog = $('wbLegacyDialog');
      const status = $('wbLegacyStatus');
      const copy = $('wbLegacyImport');
      const backup = $('wbLegacyBackup');
      const list = $('wbLegacyList');
      status.textContent = '正在读取…';
      list.textContent = '';
      copy.disabled = backup.disabled = true;
      dialog.showModal();
      try {
        const rows = await journalEvents(board);
        if (state.board !== board || !dialog.open) return;
        const matching = rows.filter(r => r.board === board.id && r.text);
        list.textContent = rows.map(r => [r.at, r.role, r.text, r.image ? '（含图片）' : ''].join(' ')).join('\n\n');
        status.textContent = '本题 ' + rows.length + ' 条，本页可导入 ' + matching.length + ' 条。';
        backup.disabled = !rows.length;
        copy.disabled = !matching.length;
        backup.onclick = () => {
          const a = document.createElement('a');
          a.download = '题有据-本题旧记录-' + board.id + '.json';
          a.href = URL.createObjectURL(new Blob([JSON.stringify(rows)], { type: 'application/json' }));
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        };
        copy.onclick = async () => {
          copy.disabled = true;
          let created = 0, skipped = 0, failed = 0;
          for (const row of matching) {
            if (!dialog.open || state.board !== board) return;
            try {
              if (await copyLocalText(board, row)) created++;
              else skipped++;
            } catch (_) { failed++; }
          }
          if (state.board !== board) return;
          status.textContent = '已导入 ' + created + ' 条，已存在 ' + skipped + ' 条，失败 ' + failed + ' 条。原记录已保留。';
          copy.disabled = false;
          if (created) void archiveRuntime.drawer?.refresh?.();
        };
      } catch (_) { status.textContent = '无法读取当前浏览器的旧记录，请检查本地存储权限。'; }
    };
  }

  function setChatQuote(tip) {
    if (!tip) return;
    const raw = String(tip.suggestion || tip.headline || '').replace(/\s+/g, ' ').trim();
    if (!raw) return;
    state.chatQuote = { tipId: String(tip.id || ''), text: raw.slice(0, 600) };
    renderChatQuoteUI();
  }

  function clearChatQuote() {
    state.chatQuote = null;
    renderChatQuoteUI();
  }

  function renderChatQuoteUI() {
    if (!els.askQuote || !els.askQuoteText) return;
    const q = state.chatQuote;
    if (!q || !q.text) {
      els.askQuote.hidden = true;
      els.askQuoteText.textContent = '';
      return;
    }
    els.askQuoteText.textContent = `引用：${q.text.slice(0, 120)}`;
    els.askQuote.hidden = false;
  }

  function scrollToQuotedTip(tipId) {
    if (!tipId || !els.companionFeed) return;
    const target = els.companionFeed.querySelector(`.wb-tip-card[data-tip-id="${tipId}"]`);
    if (!target) return;
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    target.classList.add('is-quote-highlight');
    setTimeout(() => target.classList.remove('is-quote-highlight'), 1800);
  }

  async function requestCompanionCheck({
    detailed = false,
    trigger = 'manual_check',
    hintLevel = 1,
    userMessage = '',
    userImageDataUrl = '',
    quotedTipId = '',
    quotedText = '',
    teachSticker = false,
    blankPrompt = false,
    gesture = null,
  } = {}) {
    if (!state.board) return;
    const isAuto = trigger.startsWith('auto_');
    const isSilentAuto = isAuto && trigger !== 'auto_greeting';
    if (isLanDevice() || (isAuto && (!canObserveBoard() || state.companionBusy))) return;
    if (!isAuto) {
      clearLessonRetry();
      if (trigger === 'done_check') {
        state.companionReviewRequested = true;
        stopAutoObservation();
      }
    }
    const lessonBoard = state.board;
    const lastBrain = state.companionTips.at(-1)?.brain;
    const codexWanted = !teachSticker && wantsCodex(state.tutorRoute, trigger, userMessage, detailed, lastBrain);
    const useCodex = !teachSticker && wantsCodex(state.tutorRoute, trigger, userMessage, detailed, lastBrain, state.codexConnected);
    if (codexWanted && !useCodex) {
      showToast('未连接 Codex 伴学，本次由随堂老师继续。', 'info', 2600);
      void codexHealth();
    }
    const retry = (reason) => {
      if (isAuto || state.board?.id !== boardId || state.companionSeq !== seq) return;
      state.companionRetry = { boardId, options: { trigger, hintLevel, userMessage, detailed, userImageDataUrl, teachSticker, blankPrompt, gesture } };
      $('wbRetryText').textContent = reason || '本次讲解未完成';
      $('wbRetryRow').hidden = false;
    };
    const dualMode = state.companionApi.dual_mode || 'dual';
    const fastReady = Boolean(state.companionApi.fast_brain?.ready);
    const deepReady = Boolean(state.companionApi.deep_brain?.ready);
    if (isAuto && !state.companionApi.api_ready && !fastReady) return;
    // Barge-In：正在流式输出或深度思考时用户主动发新提问/点按钮，中断旧轮次但绝不撤回已说出的旧气泡
    if (!isAuto && state.companionBusy) {
      abortPendingDeepThink({ removeStallTip: false });
    }
    if (!isAuto && trigger !== 'auto_greeting') {
      state.lastUserActivityAt = Date.now();
      state.unansweredGreetingCount = 0;
      state.unansweredAutoTips = 0;
    }

    const seq = ++state.companionSeq;
    const turnId = ++state.companionTurnId;
    const boardId = state.board.id;
    const requestId = 'req_' + (window.crypto?.randomUUID?.()?.replace(/-/g, '').slice(0, 14) || (Date.now().toString(36) + Math.random().toString(36).slice(2, 8)));
    state.activeCompanionRequestId = useCodex ? '' : requestId;
    state.activeCompanionBoardId = boardId;
    const archiveSendId = 'send-' + (window.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2));
    if (!isAuto && userMessage.trim()) {
      archiveRuntime.client?.record('user_message', {
        text: userMessage, turn_id: turnId, trigger, has_image: Boolean(userImageDataUrl),
      }, { eventId: archiveSendId, boardId });
    }
    const preferDeep = detailed && dualMode === 'dual' && deepReady;
    const firstBrain = useCodex ? 'codex' : (preferDeep || dualMode === 'deep_only' || !fastReady) ? 'deep' : 'fast';
    let resolvedBrain = firstBrain;
    let routeMetaInfo = { brainLabel: '', model: '', provider: '', reason: '' };
    if ((userMessage || userImageDataUrl) && !isAuto) {
      state.pendingUser = { seq, text: userMessage, imageUrl: userImageDataUrl };
      renderCompanionFeed();
    }
    const clearPendingUser = () => {
      if (state.pendingUser && state.pendingUser.seq === seq) {
        state.pendingUser = null;
        renderCompanionFeed();
      }
    };

    const fastController = new AbortController();
    state.fastAbortController = fastController;
    state.companionBusy = true;
    state.companionBusyBrain = firstBrain;
    state.companionBusyIsAuto = isAuto;
    state.activeThinkingCaption = '';
    state.activeStageLabel = !isAuto
      ? (trigger === 'done_check' ? '正在读取你的板书…' : '正在准备核对…')
      : '';
    state.waitingStartedAt = !isAuto ? Date.now() : 0;
    if (!isAuto && !state.pendingUser) {
      // 即使通过按钮触发（无聊天输入文本），也显示克制的真实阶段反馈与停止按钮
      state.pendingUser = { seq, text: '', imageUrl: '' };
      renderCompanionFeed();
    }
    if (state.monitor) state.monitor.setInFlight(true);
    if (!isAuto && state.monitor && typeof state.monitor.extendBudget === 'function') {
      const b = state.monitor.budgetInfo ? state.monitor.budgetInfo() : null;
      if (b && b.exhausted) state.monitor.extendBudget(5);
    }
    updateRhythmUI();

    let handoffStarted = false;
    let tip = null;
    const tipId = `${Date.now()}-${seq}`;
    try {
      await ensureQuestionCardRegions();
      const nowCapture = Date.now();
      const spatiotemporal = computeCanvasSpatiotemporalState(nowCapture);
      const captureInfo = await captureViewportSnapshotForCompanion({
        interactive: !isAuto,
        fullBoard:
          trigger === 'done_check' ||
          trigger === 'user_question' ||
          trigger === 'manual_check' ||
          trigger === 'hint_step',
        spatiotemporal,
      });
      const snapshot = captureInfo.dataUrl;
      const recentCloseupSnapshot = captureInfo.recentCloseupDataUrl || '';
      const diagnosticOverlaySnapshot = captureInfo.diagnosticOverlayDataUrl || '';
      const capturedStrokeEls = Array.isArray(captureInfo.capturedStrokeElements) ? captureInfo.capturedStrokeElements : [];
      const newStrokeEls = Array.isArray(captureInfo.newStrokeElements) ? captureInfo.newStrokeElements : [];
      const previousSnapshot = state.lastCheckedSnapshot || '';
      const telemetry = state.monitor ? state.monitor.telemetry(nowCapture) : {};
      const socialContext = collectCompanionSocialContext(nowCapture, telemetry.stroke_count);
      const spatialContext = collectCanvasSpatialContext(
        newStrokeEls,
        spatiotemporal,
        Boolean(captureInfo.hasTemporalOverlay),
        captureInfo.perceptualLayers || null,
      );
      if (spatialContext) {
        telemetry.spatial_context = spatialContext;
      }
      const filmstripDataUrl =
        firstBrain === 'deep' && captureInfo.cleanMainForFilmstrip
          ? await buildTemporalFilmstripDataUrl(captureInfo.cleanMainForFilmstrip, nowCapture)
          : '';
      const currDiffEntries = buildStrokeDiffEntries();
      const canvasDiff = computeCanvasSpatialDiff(state.lastSentStrokeSnapshot, currDiffEntries, {
        recentErases: telemetry.recent_erases,
        recentUndos: telemetry.recent_undos,
      });
      const capturedFullBoard = Boolean(captureInfo.capturedFullBoard);

      const markCapturedStrokesSeen = () => {
        if (trigger === 'auto_greeting') return;
        if (newStrokeEls.length > 0) {
          state.lastBatchStrokeElements = newStrokeEls.slice();
        }
        capturedStrokeEls.forEach((el) => state.seenStrokeElements.add(el));
        state.lastSentStrokeSnapshot = currDiffEntries;
      };

      let payloadGesture = gesture;
      if (
        gesture &&
        captureInfo &&
        captureInfo.screenW > 0 &&
        captureInfo.screenH > 0
      ) {
        if (captureInfo.canvasBounds && captureInfo.viewport && window.jsdraw?.Vec2) {
          const gxPx = (Number(gesture.x || 500) / 1000) * captureInfo.screenW;
          const gyPx = (Number(gesture.y || 500) / 1000) * captureInfo.screenH;
          const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(gxPx, gyPx));
          if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
            const rx = Math.round(Math.max(0, Math.min(1000, ((worldPt.x - captureInfo.canvasBounds.minX) / captureInfo.canvasBounds.width) * 1000)));
            const ry = Math.round(Math.max(0, Math.min(1000, ((worldPt.y - captureInfo.canvasBounds.minY) / captureInfo.canvasBounds.height) * 1000)));
            payloadGesture = { ...gesture, x: rx, y: ry };
          }
        } else if (captureInfo.crop && captureInfo.crop.cropped) {
          const gxPx = (Number(gesture.x || 500) / 1000) * captureInfo.screenW;
          const gyPx = (Number(gesture.y || 500) / 1000) * captureInfo.screenH;
          const rx = Math.round(Math.max(0, Math.min(1000, ((gxPx - captureInfo.crop.x) / captureInfo.crop.w) * 1000)));
          const ry = Math.round(Math.max(0, Math.min(1000, ((gyPx - captureInfo.crop.y) / captureInfo.crop.h) * 1000)));
          payloadGesture = { ...gesture, x: rx, y: ry };
        }
      }

      if (fastController.signal.aborted || state.companionSeq !== seq || state.board?.id !== boardId ||
          (isAuto && !canObserveBoard())) return;
      const explanation = '沿原思路展开讲清依据、条件和边界，不补做未要求的小问。';
      const data = useCodex ? await askCodex(lessonBoard, {
        action: detailed ? 'explain' : trigger, message: userMessage, level: hintLevel,
        gesture: payloadGesture, snapshot, closeup: recentCloseupSnapshot, attachment: userImageDataUrl,
      }, fastController.signal) : await apiStreamCompanion(
        `/api/whiteboards/${encodeURIComponent(boardId)}/companion/check`,
        {
          request_id: requestId,
          trigger,
          hint_level: hintLevel,
          brain: firstBrain,
          turn_id: turnId,
          archive_send_id: archiveSendId,
          user_message: userMessage || (detailed ? '请展开讲上一条回答。' : ''),
          deep_focus: detailed ? explanation : '',
          user_image_data_url: userImageDataUrl,
          quoted_tip_id: quotedTipId || '',
          quoted_text: quotedText || '',
          teach_sticker: Boolean(isCompanionStickersEnabled() && teachSticker),
          gesture: payloadGesture,
          snapshot_data_url: snapshot,
          previous_snapshot_data_url: firstBrain === 'deep' ? previousSnapshot : '',
          recent_strokes_snapshot_data_url: recentCloseupSnapshot,
          diagnostic_overlay_data_url: diagnosticOverlaySnapshot,
          temporal_filmstrip_data_url: filmstripDataUrl,
          canvas_diff: canvasDiff,
          captured_full_board: capturedFullBoard,
          social_context: socialContext,
          telemetry,
        },
        {
          signal: fastController.signal,
          onStart: (meta) => {
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (meta?.request_id) state.activeCompanionRequestId = String(meta.request_id);
            const actualBrain = meta?.brain === 'deep' ? 'deep' : (meta?.brain === 'fast' ? 'fast' : firstBrain);
            resolvedBrain = actualBrain;
            state.companionBusyBrain = actualBrain;
            routeMetaInfo = {
              brainLabel: String(meta?.brain_label || (actualBrain === 'deep' ? '推理脑' : '快脑')),
              model: String(meta?.model || ''),
              provider: String(meta?.provider || ''),
              reason: String(meta?.route_reason || ''),
            };
            if (tip) {
              tip.brain = actualBrain;
              tip.routeBrainLabel = routeMetaInfo.brainLabel;
              tip.routeModel = routeMetaInfo.model;
              tip.routeReason = routeMetaInfo.reason;
            }
            updateRhythmUI();
          },
          onStage: (stageObj) => {
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            const label = String(stageObj?.label || '').trim();
            if (label) {
              state.activeStageLabel = label;
              syncWaitingStatusDom();
              updateRhythmUI();
            }
          },
          onThinking: (caption) => {
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            state.activeThinkingCaption = caption;
            if (!state.activeStageLabel) state.activeStageLabel = caption;
            syncWaitingStatusDom();
            updateRhythmUI();
          },
          onDelta: (piece) => {
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (!tip) {
              const firstChars = piece.slice(0, 2);
              tip = {
                id: tipId,
                trigger,
                brain: resolvedBrain,
                routeBrainLabel: routeMetaInfo.brainLabel,
                routeModel: routeMetaInfo.model,
                routeReason: routeMetaInfo.reason,
                action: 'soft_whisper',
                hint_level: hintLevel,
                status: 'on_track',
                urgency: 'gentle',
                detected_stage: '沟通中',
                headline: '',
                suggestion: firstChars,
                streamTarget: piece,
                streaming: true,
                deepPending: false,
                is_bridge: false,
                is_followup: false,
                thinkingCaption: '',
                isGreetingCheck: false,
                wasGreeting: false,
                next_hint_level: Math.min(4, hintLevel + 1),
                user_message: userMessage,
                user_image_url: userImageDataUrl,
                quoted_tip_id: quotedTipId || '',
                quoted_text: quotedText || '',
                collapsed: false,
                dismissed: false,
              };
              if (state.pendingUser && state.pendingUser.seq === seq) state.pendingUser = null;
              state.companionTips.push(tip);
              renderCompanionFeed();
              updateRhythmUI();
              if (piece.length > firstChars.length) scheduleStreamingTipPaint(tip);
            } else {
              tip.streamTarget = `${tip.streamTarget ?? tip.suggestion ?? ''}${piece}`;
              scheduleStreamingTipPaint(tip);
            }
          },
        },
      );
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      if (state.activeCompanionRequestId === requestId) {
        state.activeCompanionRequestId = '';
        state.activeCompanionBoardId = '';
      }
      if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;

      const latestStrokeCount = Number(state.monitor ? state.monitor.telemetry(Date.now()).stroke_count : telemetry.stroke_count || 0);
      const boardMutatedDuringWait = latestStrokeCount !== Number(telemetry.stroke_count || 0);

      const now = Date.now();
      if (state.monitor) {
        state.monitor.markChecked(now, {
          countAsBlankPrompt: blankPrompt,
          isAuto: isAuto && trigger !== 'auto_greeting',
          isGreeting: trigger === 'auto_greeting',
        });
      }

      const res = data.result || {};
      if (trigger === 'auto_greeting' && !data.skipped && res.should_speak) {
        state.lastGreetingAt = now;
        state.unansweredGreetingCount = Number(state.unansweredGreetingCount || 0) + 1;
      }
      const actualFinalBrain = useCodex ? 'codex' : data.brain === 'deep' ? 'deep' : (data.brain === 'fast' ? 'fast' : resolvedBrain);
      resolvedBrain = actualFinalBrain;
      const shouldHandoff = Boolean(
        actualFinalBrain === 'fast' &&
        dualMode === 'dual' &&
        deepReady &&
        !data.skipped &&
        res.need_deep === true,
      );
      const thinkingCaption = String(res.thinking_caption || '').trim() || '思考中…';

      if (!shouldHandoff && !data.skipped && !boardMutatedDuringWait) {
        if (snapshot) {
          const scaled = await downscaleDataUrl(snapshot, 720);
          if (seq !== state.companionSeq || state.board?.id !== boardId) return;
          state.lastCheckedSnapshot = scaled;
        }
        markCapturedStrokesSeen();
      }

      if (trigger !== 'auto_greeting' && state.monitor && typeof state.monitor.applyAgentSchedule === 'function') {
        state.monitor.applyAgentSchedule(
          {
            nextCheckInSeconds: res.next_check_in_seconds,
            wakeOn: res.wake_on,
            action: res.action,
          },
          now,
        );
      }
      if (data.skipped) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        return;
      }

      if (typeof res.progress_percent === 'number' && res.progress_percent > 0) {
        setProgressPercent(res.progress_percent);
      }

      const action = String(res.action || (res.should_speak ? 'soft_whisper' : 'stay_silent'));

      if (action === 'stay_silent' && !res.should_speak && !shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        return;
      }

      if (action === 'quiet_nod' && !res.should_speak && !shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        state.quietNodText = String(res.headline || '思路很稳').slice(0, 12);
        state.quietNodUntil = Date.now() + 8_000;
        if (res.avatar_mood) setTransientAvatarMood(res.avatar_mood, 8_000);
        updateRhythmUI();
        return;
      }

      const hasCardText = Boolean(res.suggestion || res.headline);
      if (isSilentAuto && shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          tip = null;
          renderCompanionFeed();
        }
      } else if ((res.should_speak || shouldHandoff) && hasCardText) {
        const finalCollapsed = shouldHandoff || useCodex
          ? false
          : window.WhiteboardCompanion.shouldStartCollapsed({
              trigger,
              action,
              knock: typeof res.knock === 'boolean' ? res.knock : undefined,
              status: res.status || 'on_track',
              urgency: res.urgency || 'gentle',
            });
        if (tip) {
          const finalText = res.suggestion || (res.pin && res.pin.note) || res.headline || tip.suggestion;
          if (tip.streaming && !finalCollapsed) {
            await waitForStreamReveal(tip, finalText);
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
          }
          tip.streaming = false;
          tip.streamTarget = finalText;
          tip.action = action;
          tip.status = res.status || 'on_track';
          tip.urgency = res.urgency || 'gentle';
          tip.detected_stage = res.detected_stage || '';
          tip.headline = res.headline || '';
          tip.suggestion = finalText;
          tip.avatar_mood = res.avatar_mood || '';
          tip.sticker = !isCompanionStickersEnabled() || shouldHandoff ? null : (res.sticker || null);
          tip.learned_sticker = isCompanionStickersEnabled() ? (res.learned_sticker || null) : null;
          if (tip.learned_sticker?.url) tip.user_image_url = tip.learned_sticker.url;
          else if (userImageDataUrl && !tip.user_image_url) tip.user_image_url = userImageDataUrl;
          tip.deepPending = shouldHandoff;
          tip.is_bridge = shouldHandoff;
          tip.thinkingCaption = shouldHandoff ? thinkingCaption : '';
          tip.brain = actualFinalBrain;
          tip.routeBrainLabel = String(data.brain_label || routeMetaInfo.brainLabel || (actualFinalBrain === 'deep' ? '推理脑' : '快脑'));
          tip.routeModel = String(data.model || routeMetaInfo.model || '');
          tip.routeReason = String(data.route_reason || routeMetaInfo.reason || '');
          tip.isGreetingCheck = Boolean(trigger === 'gesture_question' && actualFinalBrain === 'fast' && !shouldHandoff);
          tip.wasGreeting = Boolean(
            (trigger === 'gesture_question' && actualFinalBrain === 'fast' && !shouldHandoff) || trigger === 'auto_greeting',
          );
          tip.next_hint_level = Math.min(4, Math.max(hintLevel + 1, Number(res.next_hint_level || hintLevel + 1)));
          tip.collapsed = finalCollapsed;
        } else {
          tip = {
            id: tipId,
            trigger,
            brain: actualFinalBrain,
            routeBrainLabel: String(data.brain_label || routeMetaInfo.brainLabel || (actualFinalBrain === 'deep' ? '推理脑' : '快脑')),
            routeModel: String(data.model || routeMetaInfo.model || ''),
            routeReason: String(data.route_reason || routeMetaInfo.reason || ''),
            action,
            hint_level: hintLevel,
            status: res.status || 'on_track',
            urgency: res.urgency || 'gentle',
            detected_stage: res.detected_stage || '',
            headline: res.headline || '',
            suggestion: res.suggestion || (res.pin && res.pin.note) || res.headline || '',
            avatar_mood: res.avatar_mood || '',
            sticker: !isCompanionStickersEnabled() || shouldHandoff ? null : (res.sticker || null),
            learned_sticker: isCompanionStickersEnabled() ? (res.learned_sticker || null) : null,
            streaming: false,
            deepPending: shouldHandoff,
            is_bridge: shouldHandoff,
            thinkingCaption: shouldHandoff ? thinkingCaption : '',
            isGreetingCheck: Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff),
            wasGreeting: Boolean(
              (trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff) || trigger === 'auto_greeting',
            ),
            next_hint_level: Math.min(4, Math.max(hintLevel + 1, Number(res.next_hint_level || hintLevel + 1))),
            user_message: userMessage,
            user_image_url: (isCompanionStickersEnabled() ? res.learned_sticker?.url : '') || userImageDataUrl,
            quoted_tip_id: quotedTipId || '',
            quoted_text: quotedText || '',
            collapsed: finalCollapsed,
            dismissed: false,
          };
          if (state.pendingUser && state.pendingUser.seq === seq) state.pendingUser = null;
          state.companionTips.push(tip);
        }
        renderCompanionFeed();
        if (useCodex && tip) {
          const turn = { id: tipId, brain: 'codex', user_message: userMessage, trigger, hint_level: hintLevel };
          void saveCodexTurn(lessonBoard, turn, res.suggestion);
        }
        if (!shouldHandoff && res.should_speak) {
          const curStrokes = state.monitor ? state.monitor.telemetry(now).stroke_count : telemetry.stroke_count || 0;
          recordCompanionSpoken({ nowMs: now, strokeCount: curStrokes, isAuto });
        }
      }

      const suppressAutoOverlay = isSilentAuto && (shouldHandoff || Boolean(tip && tip.collapsed));
      if (res.pin && res.pin.note && !suppressAutoOverlay) {
        addSpatialPin(res.pin, captureInfo, hasCardText ? tipId : '');
      }
      if (Array.isArray(res.visual_cues) && res.visual_cues.length > 0 && !suppressAutoOverlay) {
        const mappedCues = showVisualCues(res.visual_cues, captureInfo);
        if (tip && mappedCues.length > 0) {
          tip.mappedVisualCues = mappedCues;
          renderCompanionFeed();
        }
      }
      if (!shouldHandoff) {
        if (res.avatar_mood) setTransientAvatarMood(res.avatar_mood);
        if (!useCodex) state.memoryInteractionEpoch += 1;
        if (action === 'celebrate_wrap' || res.status === 'completed') {
          triggerSilentDream('wrap_up', boardId);
        }
      }
      updateRhythmUI();

      // Stage 2：快脑判断需要认真推演时，后台接力推理脑并以紧邻新气泡流式续说（绝不撤回或覆写第一条气泡）
      if (shouldHandoff) {
        if (seq !== state.companionSeq || state.board?.id !== boardId || (isAuto && !canObserveBoard())) return;
        handoffStarted = true;
        state.companionBusyBrain = 'deep';
        state.companionBusyIsAuto = isAuto;
        state.activeThinkingCaption = thinkingCaption;
        state.deepStartedStrokeCount = Number(
          state.monitor ? state.monitor.telemetry(Date.now()).stroke_count : telemetry.stroke_count || 0,
        );
        const deepController = new AbortController();
        state.deepAbortController = deepController;
        updateRhythmUI();
        const fastTip = isSilentAuto ? null : tip;
        const fastSummary = String(res.suggestion || res.headline || '').trim();
        const deepFocus = String(res.deep_focus || '').trim();
        void (async () => {
          let deepStreamStarted = false;
          let deepTip = null;
          try {
            const deepFilmstripUrl =
              captureInfo.cleanMainForFilmstrip
                ? await buildTemporalFilmstripDataUrl(captureInfo.cleanMainForFilmstrip, Date.now())
                : '';
            const deepData = await apiStreamCompanion(
              `/api/whiteboards/${encodeURIComponent(boardId)}/companion/check`,
              {
                trigger,
                hint_level: hintLevel,
                brain: 'deep',
                turn_id: turnId,
                archive_send_id: archiveSendId,
                deep_focus: deepFocus,
                user_message: userMessage,
                user_image_data_url: userImageDataUrl,
                teach_sticker: Boolean(isCompanionStickersEnabled() && teachSticker && !res.learned_sticker),
                fast_reply: isSilentAuto ? '' : fastSummary,
                gesture: payloadGesture,
                snapshot_data_url: snapshot,
                previous_snapshot_data_url: previousSnapshot,
                recent_strokes_snapshot_data_url: recentCloseupSnapshot,
                diagnostic_overlay_data_url: diagnosticOverlaySnapshot,
                temporal_filmstrip_data_url: deepFilmstripUrl,
                canvas_diff: canvasDiff,
                captured_full_board: capturedFullBoard,
                social_context: socialContext,
                telemetry,
              },
              {
                signal: deepController.signal,
                onStage: (stageObj) => {
                  if (seq !== state.companionSeq) return;
                  const label = String(stageObj?.label || '').trim();
                  if (label) {
                    state.activeStageLabel = label;
                    if (fastTip && fastTip.deepPending && !deepStreamStarted) {
                      fastTip.thinkingCaption = label;
                    }
                    syncWaitingStatusDom();
                    updateRhythmUI();
                  }
                },
                onThinking: (caption) => {
                  if (seq !== state.companionSeq) return;
                  state.activeThinkingCaption = caption;
                  state.activeStageLabel = caption;
                  if (fastTip && fastTip.deepPending && !deepStreamStarted) {
                    fastTip.thinkingCaption = caption;
                  }
                  syncWaitingStatusDom();
                  updateRhythmUI();
                },
                onDelta: (piece) => {
                  if (isSilentAuto) return;
                  if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
                  if (!deepStreamStarted) {
                    deepStreamStarted = true;
                    const firstChars = piece.slice(0, 2);
                    if (fastTip) {
                      fastTip.deepPending = false;
                      fastTip.thinkingCaption = '';
                    }
                    deepTip = {
                      id: `${Date.now()}-${seq}-d`,
                      trigger,
                      brain: 'deep',
                      is_bridge: false,
                      is_followup: Boolean(fastTip),
                      action: 'soft_whisper',
                      hint_level: hintLevel,
                      status: 'on_track',
                      urgency: 'gentle',
                      detected_stage: '推导中',
                      headline: '',
                      suggestion: firstChars,
                      streamTarget: piece,
                      streaming: true,
                      deepPending: false,
                      thinkingCaption: '',
                      isGreetingCheck: false,
                      next_hint_level: Math.min(4, hintLevel + 1),
                      user_message: fastTip ? '' : userMessage,
                      user_image_url: fastTip ? '' : userImageDataUrl,
                      collapsed: false,
                      dismissed: false,
                    };
                    state.companionTips.push(deepTip);
                    renderCompanionFeed();
                    if (piece.length > firstChars.length) scheduleStreamingTipPaint(deepTip);
                    updateRhythmUI();
                  } else if (deepTip) {
                    deepTip.streamTarget = `${deepTip.streamTarget ?? deepTip.suggestion ?? ''}${piece}`;
                    scheduleStreamingTipPaint(deepTip);
                  }
                },
              },
            );
            if (state.deepAbortController === deepController) state.deepAbortController = null;
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (deepData.skipped) {
              if (fastTip) {
                fastTip.deepPending = false;
                fastTip.thinkingCaption = '';
              }
              if (deepTip) {
                deepTip.streaming = false;
                if (!String(deepTip.suggestion || '').trim()) {
                  state.companionTips = state.companionTips.filter((t) => t.id !== deepTip.id);
                  deepTip = null;
                }
              }
              renderCompanionFeed();
              return;
            }
            if (snapshot) {
              state.lastCheckedSnapshot = await downscaleDataUrl(snapshot, 720);
            }
            markCapturedStrokesSeen();
            const deepRes = deepData.result || {};
            if (state.monitor && typeof state.monitor.applyAgentSchedule === 'function') {
              state.monitor.applyAgentSchedule(
                {
                  nextCheckInSeconds: deepRes.next_check_in_seconds,
                  wakeOn: deepRes.wake_on,
                  action: deepRes.action,
                },
                Date.now(),
              );
            }
            if (typeof deepRes.progress_percent === 'number' && deepRes.progress_percent > 0) {
              setProgressPercent(deepRes.progress_percent);
            }
            const deepAction = String(deepRes.action || 'soft_whisper');
            const deepCollapsed = window.WhiteboardCompanion.shouldStartCollapsed({
              trigger,
              action: deepAction,
              knock: typeof deepRes.knock === 'boolean' ? deepRes.knock : undefined,
              status: deepRes.status || 'on_track',
              urgency: deepRes.urgency || 'gentle',
            });
            if (fastTip) {
              fastTip.deepPending = false;
              fastTip.thinkingCaption = '';
            }
            if (isSilentAuto && !deepRes.should_speak && (deepAction === 'stay_silent' || deepAction === 'quiet_nod')) {
              if (deepTip) {
                state.companionTips = state.companionTips.filter((t) => t.id !== deepTip.id);
                deepTip = null;
                renderCompanionFeed();
              }
              if (deepAction === 'quiet_nod') {
                state.quietNodText = String(deepRes.headline || '思路很稳').slice(0, 12);
                state.quietNodUntil = Date.now() + 8_000;
                if (deepRes.avatar_mood) setTransientAvatarMood(deepRes.avatar_mood, 8_000);
                updateRhythmUI();
              }
            } else if (deepTip) {
              const deepFinalText = deepRes.should_speak
                ? (deepRes.suggestion || (deepRes.pin && deepRes.pin.note) || deepTip.suggestion)
                : deepTip.suggestion;
              if (deepTip.streaming) {
                await waitForStreamReveal(deepTip, deepFinalText);
                if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
              }
              deepTip.deepPending = false;
              deepTip.streaming = false;
              deepTip.streamTarget = deepFinalText;
              deepTip.thinkingCaption = '';
              deepTip.isGreetingCheck = false;
              if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
                deepTip.brain = 'deep';
                deepTip.action = deepAction;
                deepTip.status = deepRes.status || deepTip.status;
                deepTip.urgency = deepRes.urgency || deepTip.urgency;
                deepTip.detected_stage = deepRes.detected_stage || deepTip.detected_stage;
                deepTip.headline = deepRes.headline || deepTip.headline;
                deepTip.suggestion = deepFinalText;
                deepTip.avatar_mood = deepRes.avatar_mood || deepTip.avatar_mood || '';
                deepTip.sticker = isCompanionStickersEnabled() ? (deepRes.sticker || null) : null;
                if (isCompanionStickersEnabled() && deepRes.learned_sticker) {
                  deepTip.learned_sticker = deepRes.learned_sticker;
                  if (deepRes.learned_sticker.url) {
                    if (fastTip && !fastTip.user_image_url) fastTip.user_image_url = deepRes.learned_sticker.url;
                    else if (!fastTip) deepTip.user_image_url = deepRes.learned_sticker.url;
                  }
                }
                deepTip.next_hint_level = Math.min(
                  4,
                  Math.max(hintLevel + 1, Number(deepRes.next_hint_level || hintLevel + 1)),
                );
                if (isSilentAuto) deepTip.collapsed = deepCollapsed;
              }
              renderCompanionFeed();
            } else if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
              const newTipId = `${Date.now()}-${seq}-d`;
              if (isCompanionStickersEnabled() && deepRes.learned_sticker?.url && fastTip && !fastTip.user_image_url) {
                fastTip.user_image_url = deepRes.learned_sticker.url;
              }
              deepTip = {
                id: newTipId,
                trigger,
                brain: 'deep',
                is_bridge: false,
                is_followup: Boolean(fastTip),
                action: deepAction,
                hint_level: hintLevel,
                status: deepRes.status || 'on_track',
                urgency: deepRes.urgency || 'gentle',
                detected_stage: deepRes.detected_stage || '',
                headline: deepRes.headline || '',
                suggestion: deepRes.suggestion || (deepRes.pin && deepRes.pin.note) || deepRes.headline || '',
                avatar_mood: deepRes.avatar_mood || '',
                sticker: isCompanionStickersEnabled() ? (deepRes.sticker || null) : null,
                learned_sticker: isCompanionStickersEnabled() ? (deepRes.learned_sticker || null) : null,
                streaming: false,
                deepPending: false,
                thinkingCaption: '',
                isGreetingCheck: false,
                next_hint_level: Math.min(
                  4,
                  Math.max(hintLevel + 1, Number(deepRes.next_hint_level || hintLevel + 1)),
                ),
                user_message: fastTip ? '' : userMessage,
                user_image_url: fastTip ? '' : ((isCompanionStickersEnabled() ? deepRes.learned_sticker?.url : '') || userImageDataUrl),
                collapsed: isSilentAuto ? deepCollapsed : false,
                dismissed: false,
              };
              state.companionTips.push(deepTip);
              renderCompanionFeed();
            } else if (fastTip) {
              renderCompanionFeed();
            }
            const activeDeepTip = deepTip || fastTip;
            if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
              const nowDeep = Date.now();
              const curStrokes = state.monitor ? state.monitor.telemetry(nowDeep).stroke_count : telemetry.stroke_count || 0;
              recordCompanionSpoken({ nowMs: nowDeep, strokeCount: curStrokes, isAuto });
            }
            if (deepRes.pin && deepRes.pin.note && !(isSilentAuto && deepCollapsed)) {
              addSpatialPin(deepRes.pin, captureInfo, activeDeepTip ? activeDeepTip.id : '');
            }
            if (Array.isArray(deepRes.visual_cues) && deepRes.visual_cues.length > 0 && !(isSilentAuto && deepCollapsed)) {
              const mappedCues = showVisualCues(deepRes.visual_cues, captureInfo);
              if (activeDeepTip && mappedCues.length > 0) {
                activeDeepTip.mappedVisualCues = mappedCues;
                renderCompanionFeed();
              }
            }
            if (deepRes.avatar_mood) setTransientAvatarMood(deepRes.avatar_mood);
            state.memoryInteractionEpoch += 1;
            if (deepAction === 'celebrate_wrap' || deepRes.status === 'completed') {
              triggerSilentDream('wrap_up', boardId);
            }
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            if (seq === state.companionSeq) {
              if (fastTip) {
                fastTip.deepPending = false;
                fastTip.thinkingCaption = '';
              }
              if (deepTip) {
                deepTip.streaming = false;
                if (!String(deepTip.suggestion || '').trim()) {
                  state.companionTips = state.companionTips.filter((t) => t.id !== deepTip.id);
                }
              }
              renderCompanionFeed();
              if (!isAuto) {
                retry(err.message);
                showToast(err.message || '深入核查暂时未完成，可稍后再试', 'error', 3400);
              }
            }
          } finally {
            if (state.deepAbortController === deepController) state.deepAbortController = null;
            if (seq === state.companionSeq) {
              state.companionBusy = false;
              state.companionBusyBrain = '';
              state.companionBusyIsAuto = false;
              state.activeThinkingCaption = '';
              state.activeStageLabel = '';
              state.waitingStartedAt = 0;
              if (state.monitor) state.monitor.setInFlight(false);
              updateRhythmUI();
            }
          }
        })();
      }
    } catch (err) {
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      if (err && err.name === 'AbortError') return;
      if (tip) {
        tip.streaming = false;
        if (!String(tip.suggestion || '').trim()) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
        }
        renderCompanionFeed();
      }
      if (!isAuto) {
        retry(err.message);
        showToast(err.message || '伴学助手暂时不可用', 'error', 3600);
      }
      if (state.monitor) {
        state.monitor.markChecked(Date.now(), {
          countAsBlankPrompt: blankPrompt,
          isAuto: isAuto && trigger !== 'auto_greeting',
          isGreeting: trigger === 'auto_greeting',
        });
      }
    } finally {
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      clearPendingUser();
      if (!handoffStarted && seq === state.companionSeq) {
        state.companionBusy = false;
        state.companionBusyBrain = '';
        state.companionBusyIsAuto = false;
        state.activeThinkingCaption = '';
        state.activeStageLabel = '';
        state.waitingStartedAt = 0;
        if (state.monitor) state.monitor.setInFlight(false);
        updateRhythmUI();
      }
    }
  }

  function startCompanionTicker() {
    clearInterval(state.tickTimer);
    state.tickTimer = setInterval(() => {
      updateRhythmUI();
      if (!canObserveBoard() || state.companionBusy) return;
      const tel = typeof state.monitor.telemetry === 'function'
        ? state.monitor.telemetry(Date.now())
        : state.monitor.getTelemetry?.(Date.now());
      if (
        state.memoryInteractionEpoch > state.memoryDreamedEpoch &&
        Number(tel?.idle_seconds || 0) >= 180
      ) {
        triggerSilentDream('idle', state.board.id);
      }
      if (state.unansweredAutoTips >= 2 || Number(tel?.stroke_delta || 0) <= 0) return;
      const decision = typeof state.monitor.evaluateTick === 'function' ? state.monitor.evaluateTick(Date.now()) : null;
      if (decision) {
        void requestCompanionCheck({
          trigger: decision.trigger,
          hintLevel: decision.hintLevel,
          blankPrompt: Boolean(decision.blankPrompt),
        });
      }
    }, 1000);
  }

  // ------------------------- 导出与题库回写 -------------------------

  async function downloadPng() {
    const url = await exportCompositedPngDataUrl();
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(state.board?.title || '白板笔记').replace(/[\\/:*?"<>|]/g, '_')}.png`;
    link.click();
    showToast('已导出 PNG 图片', 'success');
  }

  function downloadSvg() {
    const svg = exportSvgText();
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(state.board?.title || '白板笔记').replace(/[\\/:*?"<>|]/g, '_')}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已导出矢量 SVG', 'success');
  }

  async function saveAsSolutionImage() {
    if (!state.board || !state.board.publication_id) {
      showToast('自由白板未绑定题目，请直接下载 PNG/SVG', 'info');
      return;
    }
    const snapshot = await exportCompositedPngDataUrl();
    try {
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/save-solution-image`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_data_url: snapshot }),
      });
      showToast(data.message || '已存为本题解析配图', 'success', 3400);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 'error', 3600);
    }
  }

  async function deleteCurrentBoard() {
    if (!state.board) return;
    const label = state.board.title || '当前草稿页';
    if (!window.confirm(`确定要删除「${label}」吗？删除后无法恢复。`)) return;
    const pubId = state.board.publication_id;
    try {
      await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}`, { method: 'DELETE' });
      state.dirty = false;
      showToast('已删除当前草稿页', 'success');
      if (pubId) {
        await openOrCreateForQuestion(pubId, { forceNew: false });
      } else {
        await openOrCreateForQuestion(null, { forceNew: true });
      }
    } catch (err) {
      showToast(err.message || '删除草稿页失败', 'error');
    }
  }

  // ------------------------- 布局与事件绑定 -------------------------

  function setupGlobalTooltip() {
    const tipEl = els.tooltip;
    if (!tipEl) return;
    let activeTarget = null;

    const hide = () => {
      activeTarget = null;
      tipEl.classList.remove('is-visible');
      tipEl.setAttribute('aria-hidden', 'true');
    };

    const show = (target) => {
      const text = target && target.getAttribute('data-tip');
      if (!text) {
        hide();
        return;
      }
      if (state.openPopoverTool && els.toolDock && els.toolDock.contains(target)) {
        hide();
        return;
      }
      if (els.exportMenu && !els.exportMenu.hidden && els.exportMenuBtn && els.exportMenuBtn.contains(target)) {
        hide();
        return;
      }
      if (els.questionBar && !els.questionBar.hidden && els.questionToggleBtn && els.questionToggleBtn.contains(target)) {
        hide();
        return;
      }
      activeTarget = target;
      tipEl.textContent = text;
      const preferTop = target.getAttribute('data-tip-pos') === 'top';
      tipEl.classList.toggle('is-above', preferTop);
      tipEl.style.left = '-9999px';
      tipEl.style.top = '-9999px';
      tipEl.classList.add('is-visible');
      tipEl.setAttribute('aria-hidden', 'false');

      const rect = target.getBoundingClientRect();
      const tipRect = tipEl.getBoundingClientRect();
      const gap = 8;
      const pad = 8;

      let left = rect.left + (rect.width - tipRect.width) / 2;
      left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));

      let useTop = preferTop;
      let top = useTop ? rect.top - tipRect.height - gap : rect.bottom + gap;
      if (!useTop && top + tipRect.height > window.innerHeight - pad) {
        useTop = true;
        top = rect.top - tipRect.height - gap;
      } else if (useTop && top < pad) {
        useTop = false;
        top = rect.bottom + gap;
      }
      top = Math.max(pad, Math.min(window.innerHeight - tipRect.height - pad, top));

      tipEl.classList.toggle('is-above', useTop);
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };

    document.addEventListener('pointerover', (evt) => {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-tip]') : null;
      if (!target) return;
      if (target !== activeTarget) show(target);
    });
    document.addEventListener('pointerout', (evt) => {
      if (!activeTarget) return;
      const related = evt.relatedTarget && evt.relatedTarget.closest ? evt.relatedTarget.closest('[data-tip]') : null;
      if (related === activeTarget) return;
      if (related) show(related);
      else hide();
    });
    document.addEventListener('focusin', (evt) => {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-tip]') : null;
      if (target) show(target);
    });
    document.addEventListener('focusout', () => hide());
    document.addEventListener('pointerdown', () => hide(), true);
    document.addEventListener('click', () => hide(), true);
    document.addEventListener('scroll', () => hide(), true);
    window.addEventListener('blur', () => hide());
  }

  function setupResizer() {
    const rawSaved = readPref(STORAGE_KEYS.companionWidth, '');
    const savedWidth = rawSaved ? Number(rawSaved) : 324;
    const initialWidth = rawSaved === '266' || rawSaved === '308' ? 324 : savedWidth;
    if (Number.isFinite(initialWidth) && initialWidth >= 256 && initialWidth <= 460) {
      els.companionPanel.style.width = `${initialWidth}px`;
    }
    state.lastStageWidth = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
    let dragging = false;
    els.resizer.addEventListener('pointerdown', (evt) => {
      dragging = true;
      state.resizingPanel = true;
      els.resizer.classList.add('is-dragging');
      els.resizer.setPointerCapture(evt.pointerId);
    });
    els.resizer.addEventListener('pointermove', (evt) => {
      if (!dragging) return;
      const prevW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth) : state.lastStageWidth;
      const next = Math.max(256, Math.min(460, window.innerWidth - evt.clientX));
      els.companionPanel.style.width = `${Math.round(next)}px`;
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || prevW) : prevW;
      if (Math.abs(nextW - prevW) >= 2) {
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
        state.lastStageWidth = nextW;
      }
      if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      state.resizingPanel = false;
      els.resizer.classList.remove('is-dragging');
      writePref(STORAGE_KEYS.companionWidth, parseInt(els.companionPanel.style.width, 10) || 324);
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextW > 0 && nextW !== state.lastStageWidth) {
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: state.lastStageWidth });
        state.lastStageWidth = nextW;
      }
      if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
    };
    els.resizer.addEventListener('pointerup', finish);
    els.resizer.addEventListener('pointercancel', finish);
    if (typeof ResizeObserver === 'function' && els.companionPanel) {
      const ro = new ResizeObserver(() => {
        if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
      });
      ro.observe(els.companionPanel);
    }
    if (typeof ResizeObserver === 'function' && els.canvasStage) {
      const stageRo = new ResizeObserver(() => {
        const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
        if (nextW > 0 && Math.abs(nextW - (state.lastStageWidth || 0)) >= 4) {
          const prevW = state.lastStageWidth || nextW;
          state.lastStageWidth = nextW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
        }
        repositionSpatialPins();
        repositionVisualCues();
        syncPhotoOverlays();
      });
      stageRo.observe(els.canvasStage);
    }
  }

  function focusAskInput() {
    if (els.companionPanel?.hidden) {
      toggleCompanionPanel(true);
    }
    if (!els.askInput) return;
    els.askInput.focus();
    const len = els.askInput.value.length;
    try {
      els.askInput.setSelectionRange(len, len);
    } catch {}
  }

  function computeUpwardPopoverPosition(triggerRect, popSize, viewportSize, { margin = 8, gap = 6 } = {}) {
    const vw = Math.max(margin * 2 + 1, Number(viewportSize?.width) || 0);
    const vh = Math.max(margin * 2 + 1, Number(viewportSize?.height) || 0);
    const pw = Math.min(Math.max(1, Number(popSize?.width) || 0), vw - margin * 2);
    const rawPh = Math.max(1, Number(popSize?.height) || 0);

    let left = Number(triggerRect?.left);
    if (!Number.isFinite(left)) left = margin;
    if (left + pw > vw - margin) {
      left = vw - margin - pw;
    }
    left = Math.max(margin, left);

    const trigTop = Number(triggerRect?.top) || 0;
    const trigBottom = Number(triggerRect?.bottom) || trigTop;
    const availAbove = Math.max(0, trigTop - gap - margin);
    const availBelow = Math.max(0, vh - margin - (trigBottom + gap));

    let placement = 'top';
    let maxHeight = Math.max(60, Math.floor(vh - margin * 2));
    let top = margin;

    if (rawPh <= availAbove) {
      placement = 'top';
      maxHeight = Math.max(60, Math.floor(availAbove));
      top = trigTop - gap - rawPh;
    } else if (rawPh <= availBelow) {
      placement = 'bottom';
      maxHeight = Math.max(60, Math.floor(availBelow));
      top = trigBottom + gap;
    } else if (availAbove >= availBelow) {
      placement = 'top';
      maxHeight = Math.max(60, Math.floor(availAbove));
      const usedH = Math.min(rawPh, maxHeight);
      top = Math.max(margin, trigTop - gap - usedH);
    } else {
      placement = 'bottom';
      maxHeight = Math.max(60, Math.floor(availBelow));
      top = trigBottom + gap;
    }
    return {
      left: Math.round(left),
      top: Math.round(top),
      placement,
      maxHeight,
    };
  }

  function positionToolsPopover() {
    if (!els.toolsPopover || !els.toolsToggleBtn || els.toolsPopover.hidden) return;
    const tRect = els.toolsToggleBtn.getBoundingClientRect();
    const pRect = els.toolsPopover.getBoundingClientRect();
    const pos = computeUpwardPopoverPosition(
      tRect,
      { width: pRect.width || 204, height: pRect.height || 220 },
      { width: window.innerWidth, height: window.innerHeight },
    );
    els.toolsPopover.style.left = `${pos.left}px`;
    els.toolsPopover.style.top = `${pos.top}px`;
    els.toolsPopover.style.maxHeight = `${pos.maxHeight}px`;
  }

  function toggleToolsPopover(forceOpen) {
    if (!els.toolsPopover || !els.toolsToggleBtn) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.toolsPopover.hidden;
    if (willOpen) {
      toggleAvatarPopover(false);
      toggleBrainDrawer(false);
      els.toolsPopover.hidden = false;
      els.toolsToggleBtn.setAttribute('aria-expanded', 'true');
      positionToolsPopover();
      requestAnimationFrame(positionToolsPopover);
    } else {
      els.toolsPopover.hidden = true;
      els.toolsToggleBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleCompanionPanel(forceOpen, { persist = true } = {}) {
    const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth || 0) : 0;
    if (!state.companionPluginActive) {
      state.companionOpen = false;
      if (els.companionPanel) els.companionPanel.hidden = true;
      if (els.resizer) els.resizer.hidden = true;
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextStageW > 0 && prevStageW > 0 && Math.abs(nextStageW - prevStageW) >= 4) {
        state.lastStageWidth = nextStageW;
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW });
      }
      return;
    }
    const next = typeof forceOpen === 'boolean' ? forceOpen : !state.companionOpen;
    state.companionOpen = next;
    if (!next) stopAutoObservation();
    els.companionPanel.hidden = !next;
    els.resizer.hidden = !next;
    els.toggleCompanionBtn.classList.toggle('is-active', next);
    els.toggleCompanionBtn.setAttribute('aria-expanded', String(next));
    if (persist) writePref(STORAGE_KEYS.companionOpen, next ? '1' : '0');
    if (!next) {
      toggleToolsPopover(false);
    } else if (state.board) {
      scheduleBoardGreeting(state.board);
    }
    const syncLayoutViewport = () => {
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextStageW > 0) {
        const refPrevW = prevStageW || state.lastStageWidth || nextStageW;
        if (Math.abs(nextStageW - refPrevW) >= 4) {
          state.lastStageWidth = nextStageW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: refPrevW });
        } else {
          state.lastStageWidth = nextStageW;
        }
      }
      repositionSpatialPins();
      repositionVisualCues();
    };
    syncLayoutViewport();
    requestAnimationFrame(syncLayoutViewport);
  }

  function bindEvents() {
    // 定制悬浮工具台事件
    els.undoBtn.addEventListener('click', () => {
      if (state.editor && state.editor.history) state.editor.history.undo();
      syncUndoRedoButtons();
    });
    els.redoBtn.addEventListener('click', () => {
      if (state.editor && state.editor.history) state.editor.history.redo();
      syncUndoRedoButtons();
    });

    els.toolDock.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      const fromAids = Boolean(els.aidsPopover && els.aidsPopover.contains(btn));
      selectTool(btn.dataset.tool, { togglePopover: true, anchorBtn: btn });
      if (fromAids) closeAidsMenu();
    });
    if (els.aidsMenuBtn && els.aidsPopover) {
      els.aidsMenuBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        if (els.exportMenu && !els.exportMenu.hidden) {
          els.exportMenu.hidden = true;
          els.exportMenuBtn?.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn?.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        const willOpen = els.aidsPopover.hidden;
        els.aidsPopover.hidden = !willOpen;
        els.aidsMenuBtn.setAttribute('aria-expanded', String(willOpen));
      });
    }
    els.toolDock.addEventListener('contextmenu', (evt) => {
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      evt.preventDefault();
      evt.stopPropagation();
      const toolKey = btn.dataset.tool;
      selectTool(toolKey);
      openToolPopover(toolKey, btn);
    });

    if (els.cyclePenBtn) {
      els.cyclePenBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeAidsMenu();
        cyclePenTool(1, { showHud: true });
      });
    }
    if (els.currentPenPill) {
      els.currentPenPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const targetTool = isPenCycleTool(state.activeTool)
          ? state.activeTool
          : (isPenCycleTool(state.lastPenTool) ? state.lastPenTool : 'pen-0');
        if (state.activeTool === targetTool && state.openPopoverTool === targetTool) {
          closeToolPopover();
          return;
        }
        selectTool(targetTool, { togglePopover: false, temporary: false, persistPen: true });
        openToolPopover(targetTool, els.currentPenPill);
      });
    }

    if (els.canvasStage) {
      const trackStagePointer = (evt) => {
        const rect = els.canvasStage.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) return;
        state.lastPointerStagePos = { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
      };
      els.canvasStage.addEventListener('pointermove', trackStagePointer, { passive: true });
      els.canvasStage.addEventListener('pointerdown', trackStagePointer, { passive: true });
    }

    els.toolPopover.addEventListener('click', (evt) => {
      evt.stopPropagation();
    });
    els.toolPopover.addEventListener('pointerdown', (evt) => {
      evt.stopPropagation();
    });

    els.popSizeSlider.addEventListener('input', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.thickness = Number(els.popSizeSlider.value) || 3;
      // #79 Part 3: 拖动期间仅做 O(1) 轻量 rAF 预览，不调 syncPopoverContents 隐藏面板/重建色板/写 localStorage
      if (state.sliderPreviewRaf) window.cancelAnimationFrame(state.sliderPreviewRaf);
      state.sliderPreviewRaf = window.requestAnimationFrame(() => {
        state.sliderPreviewRaf = 0;
        applyPenConfig(idx, { persist: false });
        updatePenSizeSliderPreviewLightweight(idx);
      });
    });
    els.popSizeSlider.addEventListener('change', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.thickness = Number(els.popSizeSlider.value) || 3;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.thickness = cfg.presets[btn.dataset.sizePreset] || cfg.thickness;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    });
    if (els.popNib) {
      els.popNib.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-nib]');
        if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg || cfg.isHighlighter) return;
        const nib = btn.dataset.nib;
        if (!['fountain', 'ballpoint', 'marker'].includes(nib)) return;
        cfg.nib = nib;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popLineStyle) {
      els.popLineStyle.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-line-style]');
        if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.dashed = btn.dataset.lineStyle === 'dashed';
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    const handlePopShapeClick = (evt) => {
      const btn = evt.target.closest('button[data-shape]');
      if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.shape = btn.dataset.shape;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    };
    els.popShapes.addEventListener('click', handlePopShapeClick);
    if (els.popSolidShapes) {
      els.popSolidShapes.addEventListener('click', handlePopShapeClick);
    }
    els.popStabBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.stabilization = !cfg.stabilization;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    els.popAutoShapeBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.autocorrect = !cfg.autocorrect;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    if (els.popScratchBtn) {
      els.popScratchBtn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.scratchErase = !cfg.scratchErase;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popSnapBtn) {
      els.popSnapBtn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.snapAnchors = !cfg.snapAnchors;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popGridSnapBtn) {
      els.popGridSnapBtn.addEventListener('click', () => {
        state.gridSnap = !state.gridSnap;
        writePref(STORAGE_KEYS.gridSnap, state.gridSnap ? '1' : '0');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
        showToast(state.gridSnap ? '已开启格点吸附（按住 Alt 可临时跳过）' : '已关闭格点吸附', 'info', 1600);
      });
    }
    els.popPressureBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.pressure = !cfg.pressure;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    if (els.popVelocityPressureBtn) {
      els.popVelocityPressureBtn.addEventListener('click', () => {
        state.velocityPressure = !state.velocityPressure;
        writePref(STORAGE_KEYS.velocityPressure, state.velocityPressure ? '1' : '0');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popPressureCurve) {
      els.popPressureCurve.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-pressure-curve]');
        if (!btn) return;
        const curve = btn.dataset.pressureCurve;
        if (!['soft', 'standard', 'firm'].includes(curve)) return;
        state.pressureCurve = curve;
        writePref(STORAGE_KEYS.pressureCurve, curve);
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popHoldDelay) {
      els.popHoldDelay.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-hold-ms]');
        if (!btn) return;
        const ms = Number(btn.dataset.holdMs);
        if (![500, 750, 1100].includes(ms)) return;
        state.holdDelayMs = ms;
        writePref(STORAGE_KEYS.holdDelayMs, String(ms));
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popLaserMode) {
      els.popLaserMode.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-laser-mode]');
        if (!btn) return;
        state.laserConfig.mode = btn.dataset.laserMode;
        saveLaserConfig();
        syncPopoverContents('laser');
        ensureLaserLoop();
      });
    }
    if (els.rulerBtn) {
      els.rulerBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        closeAidsMenu();
        toggleRuler();
      });
    }
    if (els.curtainBtn) {
      els.curtainBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        closeAidsMenu();
        toggleCurtain();
      });
    }
    if (els.snapPill) {
      els.snapPill.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.snapPill.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.snapPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-snap-action]');
        if (btn) applySnapPillAction(btn.dataset.snapAction);
      });
    }
    if (els.axesPrompt) {
      els.axesPrompt.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.axesPrompt.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.axesPrompt.addEventListener('pointerenter', () => {
        if (state.axesPrompt) {
          state.axesPrompt.hovering = true;
          clearTimeout(state.axesPrompt.timer);
          state.axesPrompt.timer = null;
        }
      });
      els.axesPrompt.addEventListener('pointerleave', () => {
        if (state.axesPrompt) {
          state.axesPrompt.hovering = false;
          armAxesPromptAutoHide();
        }
      });
      els.axesPrompt.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-axes-action]');
        if (!btn) return;
        if (btn.dataset.axesAction === 'create') {
          confirmCreateAxesFromPrompt();
        } else if (btn.dataset.axesAction === 'dismiss') {
          dismissAxesPrompt({ remember: true });
        }
      });
    }
    if (els.stylusSettingsBtn) {
      els.stylusSettingsBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (els.exportMenu) els.exportMenu.hidden = true;
        if (els.exportMenuBtn) {
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        const targetPenKey = String(state.activeTool || '').startsWith('pen-') ? state.activeTool : 'pen-0';
        if (state.activeTool !== targetPenKey) selectTool(targetPenKey);
        const anchorBtn = els.toolDock?.querySelector(`button[data-tool="${targetPenKey}"]`);
        openToolPopover(targetPenKey, anchorBtn);
        if (els.stylusStatusBar && typeof els.stylusStatusBar.scrollIntoView === 'function') {
          els.stylusStatusBar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
    if (typeof window !== 'undefined') {
      const syncExternalWbPrefs = () => {
        loadSavedPenConfigs();
    syncAllPenBarSamples();
    syncCurrentPenUI();
        for (let i = 0; i < state.penConfigs.length; i += 1) {
          applyPenConfig(i);
        }
        applyPaperStyle(readPref(STORAGE_KEYS.paperStyle, 'blank'), { persist: false, applyToEditor: true });
        applyPalmRejection(readPref(STORAGE_KEYS.palmReject, '0') === '1');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      };
      window.addEventListener('storage', (evt) => {
        if (evt && evt.key && Object.values(STORAGE_KEYS).includes(evt.key)) {
          syncExternalWbPrefs();
        }
      });
      window.addEventListener('tug:whiteboard-settings-changed', syncExternalWbPrefs);
    }
    if (els.fitViewBtn) {
      els.fitViewBtn.addEventListener('click', () => {
        els.exportMenu.hidden = true;
        fitAllContentToView();
      });
    }
    if (els.shortcutsBtn) {
      els.shortcutsBtn.addEventListener('click', () => {
        els.exportMenu.hidden = true;
        toggleShortcutsModal(true);
      });
    }
    if (els.shortcutsCloseBtn) {
      els.shortcutsCloseBtn.addEventListener('click', () => toggleShortcutsModal(false));
    }
    if (els.shortcutsModal) {
      els.shortcutsModal.addEventListener('click', (evt) => {
        if (evt.target === els.shortcutsModal) toggleShortcutsModal(false);
      });
    }

    els.popEraserMode.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-eraser-mode]');
      if (!btn) return;
      state.eraserConfig.mode = btn.dataset.eraserMode;
      applyEraserConfig();
      syncPopoverContents('eraser');
    });
    els.popEraserSlider.addEventListener('input', () => {
      state.eraserConfig.thickness = Number(els.popEraserSlider.value) || 14;
      applyEraserConfig();
      if (els.popEraserValue) els.popEraserValue.textContent = `${state.eraserConfig.thickness}px`;
    });
    els.clearCanvasBtn.addEventListener('click', () => clearCurrentCanvas());

    els.popSelectMode.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-select-mode]');
      if (!btn) return;
      state.selectConfig.mode = btn.dataset.selectMode;
      applySelectConfig();
      syncPopoverContents('select');
    });
    els.popTextSizes.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-text-size]');
      if (!btn) return;
      state.textConfig.size = Number(btn.dataset.textSize) || 26;
      applyTextConfig();
      syncPopoverContents('text');
    });

    els.insertImageBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeToolPopover();
      closeAidsMenu();
      els.insertImageInput.click();
    });
    els.insertImageInput.addEventListener('change', () => {
      const file = els.insertImageInput.files && els.insertImageInput.files[0];
      els.insertImageInput.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          void insertImageUrlOntoCanvas(reader.result, file.name || '插入图片');
        }
      };
      reader.readAsDataURL(file);
    });

    // 在纸面上落笔时立即收起属性浮卡、更多菜单与展开的画布锚点气泡，完全不挡写字
    let stylusBarrelPrevTool = null;
    let rightClickDownPt = null;
    els.canvasHost.addEventListener('pointerdown', (evt) => {
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
        setInputMode('pen');
      } else if (evt.pointerType === 'mouse') {
        if (Date.now() - (state.lastPenActivityAt || 0) < 320) return;
        setInputMode('mouse');
      }
      if (state.editor?.viewport && window.jsdraw?.Vec2) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (sp) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.lastPointerCanvas = { x: cp.x, y: cp.y };
        }
      }
      closeToolPopover();
      toggleToolsPopover(false);
      state.spatialPins.forEach((pin) => { pin.open = false; });
      if (els.pinLayer) {
        els.pinLayer.querySelectorAll('.wb-spot-pin.is-open').forEach((node) => node.classList.remove('is-open'));
      }
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
      toggleAvatarPopover(false);
      toggleBrainDrawer(false);
      toggleToolsPopover(false);
      hideAxesPrompt();

      // 右键按下：命中规整图形/坐标系时截停画布平移，按住直接拖动图形位置，松手未拖则交由 contextmenu 弹出微调菜单
      if (evt.button === 2 && evt.pointerType !== 'pen') {
        rightClickDownPt = { x: evt.clientX, y: evt.clientY };
        const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const hit = screenPt ? findSnappedShapeAtScreenPoint(screenPt) : null;
        if (hit) {
          evt.stopPropagation();
          evt.preventDefault();
          beginShapeDrag(evt, hit, { mode: 'right' });
          return;
        }
        const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
        if (hitImg) {
          evt.stopPropagation();
          evt.preventDefault();
          hideSnapPill();
          hideCardFigBar();
          beginImageMoveDrag(evt, hitImg, { mode: 'right' });
          return;
        }
        hideSnapPill();
      } else {
        rightClickDownPt = null;
        if (evt.button === 0) {
          const hitNode = hitSharedNodeAtClient(evt.clientX, evt.clientY);
          if (hitNode && evt.pointerType !== 'pen') {
            state.selectedSharedNodeId = hitNode.id;
            showSharedNodeSplitPill(hitNode.id);
          } else if (state.selectedSharedNodeId) {
            state.selectedSharedNodeId = null;
            hideSharedNodeSplitPill();
          }
          const paramHit = hitParametricHandleAtClient(evt.clientX, evt.clientY);
          if (paramHit) {
            evt.stopPropagation();
            evt.preventDefault();
            beginParametricHandleDrag(evt, paramHit.entry, paramHit.handle);
            return;
          }
        }
        const movable = evt.button === 0 ? getActiveMovableShapeEntry() : null;
        if (movable) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          if (screenPt && isScreenPointOnShapeEntry(screenPt, movable)) {
            evt.stopPropagation();
            evt.preventDefault();
            beginShapeDrag(evt, movable, {
              mode: 'left',
              fromSnapPill: !state.armedShapeMoveEntry,
              fromArmedMove: Boolean(state.armedShapeMoveEntry),
            });
            return;
          }
        }
        if (evt.button === 0 && state.activeImageOverlay?.armedMove && state.activeImageOverlay.element) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (hitImg && hitImg === state.activeImageOverlay.element) {
            evt.stopPropagation();
            evt.preventDefault();
            beginImageMoveDrag(evt, hitImg, { mode: 'left', fromPill: true, fromArmedMove: true });
            return;
          }
        }
        hideSnapPill();
        hideCardFigBar();
        if (state.activeImageOverlay?.showPill) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (!hitImg || hitImg !== state.activeImageOverlay.element) {
            clearCanvasImageOverlay();
          } else {
            // 在已选中的独立图片上直接落笔写字：收起操作胶囊，保留淡框方便画完再调
            selectCanvasImage(hitImg, { showPill: false, subtle: true, armedMove: false });
          }
        }
        if (evt.button === 0 && state.activeTool === 'select') {
          state.selectClickDown = { clientX: evt.clientX, clientY: evt.clientY, pointerId: evt.pointerId };
        } else {
          state.selectClickDown = null;
        }
        if (
          evt.button === 0 &&
          (String(state.activeTool || '').startsWith('pen-') || state.activeTool === 'eraser' || state.activeTool === 'laser')
        ) {
          els.canvasStage?.classList.add('is-ink-drawing');
          state.isStrokeActive = true;
        }
      }

      // 数位笔侧键（barrel button，兼容压下笔尖同时按侧键的位掩码 buttons & 2）与尾部橡皮擦（buttons & 32）
      if (
        evt.pointerType === 'pen' &&
        ((evt.buttons & 2) !== 0 || (evt.buttons & 32) !== 0 || evt.button === 5) &&
        String(state.activeTool || '').startsWith('pen-')
      ) {
        stylusBarrelPrevTool = state.activeTool;
        selectTool('eraser');
      }
    }, true);

    // 右键画布上的规整图形/坐标系时弹出微调胶囊（拖动位置 / 虚线 / 加箭头 / 半虚线 / 还原手绘）；若命中题卡配图或独立照片则弹出照片缩放条
    els.canvasHost.addEventListener('contextmenu', (evt) => {
      const downPt = rightClickDownPt;
      rightClickDownPt = null;
      evt.preventDefault();
      if (Date.now() < (state.suppressContextMenuUntil || 0)) {
        evt.stopPropagation();
        return;
      }
      if (state.shapeDrag?.active && state.shapeDrag.mode === 'right' && state.shapeDrag.moved) {
        evt.stopPropagation();
        return;
      }
      if (state.imageDrag?.active && state.imageDrag.mode === 'right' && state.imageDrag.moved) {
        evt.stopPropagation();
        return;
      }
      if (downPt && Math.hypot(evt.clientX - downPt.x, evt.clientY - downPt.y) > 16) {
        return;
      }
      if (!els.canvasStage) return;
      const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
      const hitRect = (renderArea || els.canvasStage).getBoundingClientRect();
      const stageRect = els.canvasStage.getBoundingClientRect();
      const screenPt = { x: evt.clientX - hitRect.left, y: evt.clientY - hitRect.top };
      const anchorScreen = { x: evt.clientX - stageRect.left, y: evt.clientY - stageRect.top };
      const hit = findSnappedShapeAtScreenPoint(screenPt);
      if (hit) {
        evt.stopPropagation();
        closeToolPopover();
        toggleAvatarPopover(false);
        toggleBrainDrawer(false);
        toggleToolsPopover(false);
        hideCardFigBar();
        clearCanvasImageOverlay();
        showSnapPill(hit, { anchorScreen });
      } else {
        hideSnapPill();
        const hitImg = findStandaloneImageAtScreenPoint(screenPt);
        if (hitImg) {
          evt.stopPropagation();
          closeToolPopover();
          toggleAvatarPopover(false);
          toggleBrainDrawer(false);
          toggleToolsPopover(false);
          selectCanvasImage(hitImg, { showPill: true, subtle: false, armedMove: false });
          return;
        }
        const hitCardFig = findCardFigureAtStagePoint(anchorScreen);
        if (hitCardFig) {
          evt.stopPropagation();
          closeToolPopover();
          toggleAvatarPopover(false);
          toggleBrainDrawer(false);
          toggleToolsPopover(false);
          openCardFigBar(hitCardFig.hitFigureIdx);
        } else {
          hideCardFigBar();
        }
      }
    }, true);

    els.canvasHost.addEventListener('pointermove', (evt) => {
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
        setInputMode('pen');
      } else if (evt.pointerType === 'mouse') {
        if (Date.now() - (state.lastPenActivityAt || 0) < 320) return;
        setInputMode('mouse');
      }
      if (state.editor?.viewport && window.jsdraw?.Vec2) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (sp) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.lastPointerCanvas = { x: cp.x, y: cp.y };
        }
      }
      if (state.paramHandleDrag?.active || state.shapeDrag?.active || state.imageDrag?.active || state.cardFigDrag?.active) return;
      if (evt.buttons === 0) {
        const isPenHover = evt.pointerType === 'pen' || state.inputMode === 'pen';
        const paramHover = !isPenHover && Boolean(hitParametricHandleAtClient(evt.clientX, evt.clientY));
        els.canvasStage?.classList.toggle('is-param-handle-hover', paramHover);
        const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const movable = getActiveMovableShapeEntry();
        let moveHover = false;
        if (!isPenHover && movable && screenPt && isScreenPointOnShapeEntry(screenPt, movable)) {
          moveHover = true;
        }
        if (state.activeTool !== 'select' && screenPt) {
          if (isPenHover) {
            if (state.activeImageOverlay?.subtle && !state.activeImageOverlay?.showPill) {
              clearCanvasImageOverlay();
            }
          } else {
            const hitImg = findStandaloneImageAtScreenPoint(screenPt);
            if (state.activeImageOverlay?.armedMove && hitImg === state.activeImageOverlay.element) {
              moveHover = true;
            }
            if (!state.activeImageOverlay || !state.activeImageOverlay.showPill) {
              if (hitImg) {
                if (!state.activeImageOverlay || state.activeImageOverlay.element !== hitImg) {
                  selectCanvasImage(hitImg, { showPill: false, subtle: true, armedMove: false });
                }
              } else if (state.activeImageOverlay?.subtle) {
                clearCanvasImageOverlay();
              }
            }
          }
        }
        if (moveHover !== Boolean(els.canvasStage?.classList.contains('is-shape-move-hover'))) {
          setShapeMoveHover(moveHover);
        }
      }
      if (!state.activePenRawMove || !els.canvasStage) return;
      const rect = state.gestureTracker?.rect || els.canvasStage.getBoundingClientRect();
      state.activePenRawMove({ x: evt.clientX - rect.left, y: evt.clientY - rect.top });
    }, { passive: true });

    window.addEventListener('pointermove', (evt) => {
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        const drag = state.cardFigDrag;
        const dx = evt.clientX - drag.startClientX;
        const dy = evt.clientY - drag.startClientY;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        if (!drag.moved) {
          drag.moved = true;
          hideCardFigBar();
          if (els.cardFigHandle) els.cardFigHandle.hidden = true;
        }
        const deltaScreen = Math.abs(dx) >= Math.abs(dy * 0.85)
          ? dx
          : dy * Math.max(0.6, Math.min(2.2, drag.aspect));
        const nextFigW = Math.round(
          Math.max(drag.minW, Math.min(drag.maxW, drag.startFigW + deltaScreen / Math.max(0.25, drag.vpScale))),
        );
        drag.targetFigW = nextFigW;
        const previewW = nextFigW * drag.vpScale;
        const previewH = (nextFigW / Math.max(0.35, drag.aspect)) * drag.vpScale;
        const willStack = !drag.isImageOnly && nextFigW > CARD_FIGURE_ROW_MAX;
        const badgeText = willStack && drag.startLayoutMode === 'row'
          ? `${nextFigW}px · 下方大图`
          : `${nextFigW}px`;
        showPhotoResizePreview(
          {
            x: drag.startFigScreen.x,
            y: drag.startFigScreen.y,
            w: previewW,
            h: previewH,
          },
          badgeText,
        );
        return;
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateImageDrag(evt);
        return;
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateParametricHandleDrag(evt);
        return;
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateShapeDrag(evt);
      }
    }, true);

    window.addEventListener('pointercancel', (evt) => {
      els.canvasStage?.classList.remove('is-ink-drawing');
      state.isStrokeActive = false;
      state.selectClickDown = null;
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        cancelCardFigDrag();
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        cancelImageDrag();
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        cancelParametricHandleDrag();
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        cancelShapeDrag();
      }
      if (stylusBarrelPrevTool) {
        const restore = stylusBarrelPrevTool;
        stylusBarrelPrevTool = null;
        selectTool(restore);
      }
      if (state.pendingPenSwitch) {
        queueMicrotask(() => flushPendingPenCycle());
      }
    }, true);

    window.addEventListener('pointerup', (evt) => {
      els.canvasStage?.classList.remove('is-ink-drawing');
      const hadPendingPenSwitch = Boolean(state.pendingPenSwitch);
      state.isStrokeActive = false;
      if (hadPendingPenSwitch) {
        // 延后到当前抬笔事件被 js-draw 完成提交后再切换笔，保证这一笔完整使用原来的笔
        setTimeout(() => flushPendingPenCycle(), 0);
      }
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        const drag = state.cardFigDrag;
        const moved = drag.moved;
        const targetFigW = drag.targetFigW;
        drag.active = false;
        drag.pointerId = null;
        drag.moved = false;
        hidePhotoResizePreview();
        state.suppressPhotoOutsideClickUntil = Date.now() + 280;
        if (moved) {
          void resizeQuestionCardFigure(targetFigW);
        } else if (state.cardFigBarOpen) {
          hideCardFigBar();
        } else {
          openCardFigBar(0);
        }
        return;
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        if (state.imageDrag.moved) {
          rightClickDownPt = null;
        }
        finishImageDrag(evt);
        return;
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        finishParametricHandleDrag();
        return;
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        if (state.shapeDrag.moved) {
          rightClickDownPt = null;
        }
        finishShapeDrag(evt);
      }
      if (stylusBarrelPrevTool) {
        const restore = stylusBarrelPrevTool;
        stylusBarrelPrevTool = null;
        selectTool(restore);
      }
      if (state.activeTool === 'select') {
        const down = state.selectClickDown;
        state.selectClickDown = null;
        if (
          down &&
          down.pointerId === evt.pointerId &&
          Math.hypot(evt.clientX - down.clientX, evt.clientY - down.clientY) <= 6
        ) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          setTimeout(() => {
            if (state.activeTool !== 'select') return;
            if (getActiveSelectedElements().length === 0 && screenPt) {
              const hitImg = findAnyCanvasImageAtScreenPoint(screenPt);
              if (hitImg && typeof state.tools.select?.setSelection === 'function') {
                state.tools.select.setSelection([hitImg]);
              }
            }
            syncLassoMagicBar();
          }, 25);
        } else {
          setTimeout(() => syncLassoMagicBar(), 30);
        }
      }
    }, true);

    window.addEventListener('copy', (evt) => {
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;
      const elems = getActiveSelectedElements();
      if (!elems.length) return;
      if (copyElementsToCanvasClipboard(elems)) {
        evt.preventDefault();
        try {
          evt.clipboardData?.setData('application/x-tiyouju-wb', String(state.canvasClipboard.copiedAt));
          evt.clipboardData?.setData('text/plain', '');
        } catch (_) {}
      }
    }, true);

    window.addEventListener('paste', (evt) => {
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;
      const dt = evt.clipboardData;
      const types = dt && dt.types ? Array.from(dt.types) : [];
      if (types.includes('application/x-tiyouju-wb') && state.canvasClipboard?.elements?.length) {
        evt.preventDefault();
        evt.stopPropagation();
        pasteCanvasClipboardAt();
        return;
      }
      const items = dt && dt.items;
      if (items && items.length) {
        for (const item of items) {
          if (item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            evt.preventDefault();
            evt.stopPropagation();
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string') {
                void insertImageUrlOntoCanvas(reader.result, '粘贴图片');
              }
            };
            reader.readAsDataURL(file);
            return;
          }
        }
      }
      if (state.canvasClipboard?.elements?.length) {
        evt.preventDefault();
        evt.stopPropagation();
        pasteCanvasClipboardAt();
      }
    }, true);

    els.boardSelect.addEventListener('change', () => {
      const nextId = els.boardSelect.value;
      if (nextId && (!state.board || nextId !== state.board.id)) {
        void loadBoardById(nextId);
      }
    });

    els.newBoardBtn.addEventListener('click', () => {
      const pubId = state.board ? state.board.publication_id : (state.questionQueue[state.questionIndex] || null);
      void openOrCreateForQuestion(pubId, { forceNew: true });
    });

    els.paperSegmented.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-paper]');
      if (!btn) return;
      applyPaperStyle(btn.dataset.paper, { persist: true, applyToEditor: true });
    });

    els.palmRejectBtn.addEventListener('click', () => {
      applyPalmRejection(!state.palmReject);
      showToast(state.palmReject ? '防误触已开启：单指仅平移，笔/鼠标书写' : '已关闭防误触', 'info', 2000);
    });

    els.saveBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      els.exportMenuBtn.setAttribute('aria-expanded', 'false');
      void saveCurrentBoard({ silent: false });
    });

    els.exportMenu.addEventListener('click', (evt) => {
      evt.stopPropagation();
    });
    els.exportMenuBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeToolPopover();
      closeAidsMenu();
      toggleToolsPopover(false);
      const willOpen = els.exportMenu.hidden;
      els.exportMenu.hidden = !willOpen;
      els.exportMenuBtn.setAttribute('aria-expanded', String(willOpen));
      els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.toggle('is-open', willOpen);
    });
    document.addEventListener('click', (evt) => {
      closeToolPopover();
      if (!els.aidsMenuWrap || !(evt.target instanceof Node) || !els.aidsMenuWrap.contains(evt.target)) {
        closeAidsMenu();
      }
      const inCanvas = Boolean(els.canvasHost && evt.target instanceof Node && els.canvasHost.contains(evt.target));
      hideSnapPill({ keepArmedMove: inCanvas });
      if (!els.axesPrompt || !(evt.target instanceof Node) || !els.axesPrompt.contains(evt.target)) {
        hideAxesPrompt();
      }
      const inPhotoUi =
        evt.target instanceof Node &&
        Boolean(
          (els.cardFigHandle && els.cardFigHandle.contains(evt.target)) ||
          (els.cardFigBar && els.cardFigBar.contains(evt.target)) ||
          (els.imageFrame && els.imageFrame.contains(evt.target)) ||
          (els.imagePill && els.imagePill.contains(evt.target)),
        );
      if (!inPhotoUi && !inCanvas && Date.now() >= (state.suppressPhotoOutsideClickUntil || 0)) {
        hideCardFigBar();
        clearCanvasImageOverlay();
      }
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
      toggleAvatarPopover(false);
      toggleBrainDrawer(false);
      toggleToolsPopover(false);
    });
    els.exportPngBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void downloadPng();
    });
    els.exportSvgBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      downloadSvg();
    });
    els.saveSolutionImgBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void saveAsSolutionImage();
    });
    if (els.lanNewDraftBtn) {
      els.lanNewDraftBtn.addEventListener('click', () => {
        if (!isLanWriteEnabled()) return;
        void openOrCreateForQuestion(state.board?.publication_id || null, { forceNew: true });
      });
    }
    els.deleteBoardBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void deleteCurrentBoard();
    });

    els.toggleCompanionBtn.addEventListener('click', () => toggleCompanionPanel());
    if (els.closeCompanionBtn) {
      els.closeCompanionBtn.addEventListener('click', () => toggleCompanionPanel(false));
    }
    if (els.companionSettingsBtn) {
      els.companionSettingsBtn.addEventListener('click', async () => {
        const mod = await ensureCompanionPluginSettingsLoaded();
        if (mod && typeof mod.openModal === 'function') {
          mod.openModal();
        }
      });
    }
    window.addEventListener('tug:companion-settings-changed', () => {
      void refreshCompanionApiStatus();
    });
    window.addEventListener('tug:plugins-changed', () => {
      void refreshCompanionApiStatus();
    });

    if (els.questionToggleBtn) {
      els.questionToggleBtn.addEventListener('click', () => {
        if (!state.board || !state.board.question) return;
        setQuestionPopoverOpen(els.questionBar.hidden);
      });
    }

    els.collapseQuestionBtn.addEventListener('click', () => {
      setQuestionPopoverOpen(false);
    });

    els.stampQuestionBtn.addEventListener('click', () => {
      setQuestionPopoverOpen(false);
      void placeQuestionCardOnCanvas({ auto: false });
    });

    els.prevQuestionBtn.addEventListener('click', () => {
      if (state.questionIndex > 0) {
        state.questionIndex -= 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });
    els.nextQuestionBtn.addEventListener('click', () => {
      if (state.questionIndex < state.questionQueue.length - 1) {
        state.questionIndex += 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });

    els.companionModeSeg.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-mode]');
      if (!btn) return;
      setCompanionMode(btn.dataset.mode);
    });

    els.snoozeBtn.addEventListener('click', () => {
      if (!state.monitor) return;
      if (state.monitor.isSnoozed()) {
        state.monitor.clearSnooze();
        showToast('已恢复伴学轻巡检', 'info', 1800);
      } else {
        state.monitor.snooze(5 * 60_000);
        stopAutoObservation();
        showToast('已开启免打扰 5 分钟，专心做题吧', 'info', 2200);
      }
      updateRhythmUI();
    });

    if (els.doneCheckBtn) {
      els.doneCheckBtn.addEventListener('click', () => {
        toggleToolsPopover(false);
        void requestCompanionCheck({ trigger: 'done_check', hintLevel: 3 });
      });
    }

    const getToolsMenuItems = () => (
      els.toolsPopover
        ? Array.from(els.toolsPopover.querySelectorAll('button[role="menuitem"]:not(:disabled)'))
        : []
    );

    if (els.toolsToggleBtn) {
      els.toolsToggleBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleToolsPopover();
      });
      els.toolsToggleBtn.addEventListener('keydown', (evt) => {
        if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
          evt.preventDefault();
          toggleToolsPopover(true);
          const items = getToolsMenuItems();
          if (items.length > 0) {
            (evt.key === 'ArrowUp' ? items[items.length - 1] : items[0]).focus();
          }
        }
      });
    }
    if (els.toolsPopover) {
      els.toolsPopover.addEventListener('click', (evt) => evt.stopPropagation());
      els.toolsPopover.addEventListener('keydown', (evt) => {
        const items = getToolsMenuItems();
        if (evt.key === 'Escape') {
          evt.preventDefault();
          evt.stopPropagation();
          toggleToolsPopover(false);
          els.toolsToggleBtn?.focus();
          return;
        }
        if (items.length === 0) return;
        const curIdx = items.indexOf(document.activeElement);
        if (evt.key === 'ArrowDown') {
          evt.preventDefault();
          items[(curIdx + 1) % items.length].focus();
        } else if (evt.key === 'ArrowUp') {
          evt.preventDefault();
          items[(curIdx - 1 + items.length) % items.length].focus();
        } else if (evt.key === 'Home') {
          evt.preventDefault();
          items[0].focus();
        } else if (evt.key === 'End') {
          evt.preventDefault();
          items[items.length - 1].focus();
        }
      });
    }
    window.addEventListener('resize', () => {
      if (els.toolsPopover && !els.toolsPopover.hidden) positionToolsPopover();
    });

    if (els.manualCheckBtn) {
      els.manualCheckBtn.addEventListener('click', () => {
        toggleToolsPopover(false);
        void requestCompanionCheck({ trigger: 'manual_check', hintLevel: 1 });
      });
    }

    document.querySelectorAll('.wb-ladder-btn[data-hint-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleToolsPopover(false);
        const level = Number(btn.dataset.hintLevel || 1);
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: level });
      });
    });

    if (els.avatarBtn) {
      els.avatarBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleAvatarPopover();
      });
    }
    if (els.avatarPopover) {
      els.avatarPopover.addEventListener('click', (evt) => evt.stopPropagation());
    }
    if (els.companionPanel) {
      // 兼容 --noreload 尚未重启后端时，默认头像自动切换至内联 WebP 兜底
      els.companionPanel.addEventListener('error', (evt) => {
        const target = evt.target;
        if (!target || target.tagName !== 'IMG') return;
        const presetKey = String(target.dataset?.avatarPreset || '').trim();
        if (!presetKey || !PRESET_AVATAR_FALLBACK_DATA[presetKey]) return;
        if (target.getAttribute('src') === PRESET_AVATAR_FALLBACK_DATA[presetKey]) return;
        state.useInlinePresetAvatars = true;
        applyInlinePresetFallbackToDom();
      }, true);
    }
    if (els.uploadAvatarBtn && els.avatarFileInput) {
      els.uploadAvatarBtn.addEventListener('click', () => {
        els.avatarFileInput.click();
      });
      els.avatarFileInput.addEventListener('change', () => {
        const file = els.avatarFileInput.files && els.avatarFileInput.files[0];
        if (file) void uploadCompanionAvatar(file);
      });
    }
    if (els.resetAvatarBtn) {
      els.resetAvatarBtn.addEventListener('click', () => {
        void resetCompanionAvatar();
      });
    }

    if (els.brainBtn) {
      els.brainBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleBrainDrawer();
      });
    }
    if (els.brainPopover) {
      els.brainPopover.addEventListener('click', (evt) => evt.stopPropagation());
    }
    if (els.brainDualSeg) {
      els.brainDualSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-dual]');
        if (!btn) return;
        void selectBrainDualMode(btn.dataset.dual);
      });
    }
    if (els.brainFastModeSeg) {
      els.brainFastModeSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-fast-mode]');
        if (!btn) return;
        void selectBrainFastMode(btn.dataset.fastMode);
      });
    }
    if (els.brainFastProvider) {
      els.brainFastProvider.addEventListener('change', () => {
        const prov = els.brainFastProvider.value;
        const eng = (state.brainEngines || []).find((e) => e.provider === prov);
        fillBrainModelSelect(els.brainFastModelSelect, els.brainFastModel, eng?.models || [], eng?.models?.[0] || '');
        if (eng && !eng.configured) {
          setBrainStatusText(els.brainFastStatus, '该服务商还没填密钥，请先点下方去填写', 'is-error');
        } else if (eng?.models?.[0]) {
          void saveBrainFastCustom();
        }
        if (els.brainFastSaveBtn) {
          els.brainFastSaveBtn.disabled = state.brainBusy || Boolean(eng && !eng.configured);
        }
        if (els.brainFastTestBtn) {
          els.brainFastTestBtn.disabled = state.brainBusy || Boolean(eng && !eng.configured);
        }
      });
    }
    if (els.brainFastModelSelect) {
      els.brainFastModelSelect.addEventListener('change', () => {
        if (els.brainFastModelSelect.value === WB_CUSTOM_MODEL_OPT) {
          if (els.brainFastModel) {
            els.brainFastModel.hidden = false;
            els.brainFastModel.focus();
          }
        } else {
          if (els.brainFastModel) {
            els.brainFastModel.hidden = true;
            els.brainFastModel.value = els.brainFastModelSelect.value;
          }
          void saveBrainFastCustom();
        }
      });
    }
    if (els.brainFastModel) {
      els.brainFastModel.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter') {
          evt.preventDefault();
          void saveBrainFastCustom();
        }
      });
    }
    if (els.brainFastSaveBtn) {
      els.brainFastSaveBtn.addEventListener('click', () => {
        void saveBrainFastCustom();
      });
    }
    if (els.brainFastTestBtn) {
      els.brainFastTestBtn.addEventListener('click', () => {
        void testBrainModelNonBlocking('fast');
      });
    }
    if (els.brainSlowProvider) {
      els.brainSlowProvider.addEventListener('change', () => {
        const prov = els.brainSlowProvider.value;
        const eng = (state.intakeEngines || []).find((e) => e.provider === prov);
        const choices = state.intakeModels?.[prov] || eng?.models || [];
        const nextModel = eng?.default_model || choices[0] || '';
        fillBrainModelSelect(els.brainSlowModelSelect, els.brainSlowModel, choices, nextModel);
        renderBrainDrawer({ preserveInputs: true });
        if (eng && !eng.available) {
          setBrainStatusText(els.brainSlowStatus, '这个引擎还没填密钥，请先点下方填写', 'is-error');
        } else if (nextModel) {
          void saveBrainSlowModel();
        }
      });
    }
    if (els.brainSlowModelSelect) {
      els.brainSlowModelSelect.addEventListener('change', () => {
        if (els.brainSlowModelSelect.value === WB_CUSTOM_MODEL_OPT) {
          if (els.brainSlowModel) {
            els.brainSlowModel.hidden = false;
            els.brainSlowModel.focus();
          }
          renderBrainDrawer({ preserveInputs: true });
        } else {
          if (els.brainSlowModel) {
            els.brainSlowModel.hidden = true;
            els.brainSlowModel.value = els.brainSlowModelSelect.value;
          }
          void saveBrainSlowModel();
        }
      });
    }
    if (els.brainSlowModel) {
      els.brainSlowModel.addEventListener('input', () => {
        renderBrainDrawer({ preserveInputs: true });
      });
      els.brainSlowModel.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter') {
          evt.preventDefault();
          void saveBrainSlowModel();
        }
      });
      els.brainSlowModel.addEventListener('blur', () => {
        if (!els.brainSlowModel.hidden && String(els.brainSlowModel.value || '').trim()) {
          void saveBrainSlowModel({ silent: true });
        }
      });
    }
    if (els.brainSlowTestBtn) {
      els.brainSlowTestBtn.addEventListener('click', () => {
        void saveAndTestBrainSlow();
      });
    }

    els.personaPill?.addEventListener('click', () => els.companionSettingsBtn?.click());

    els.revealSolutionBtn.addEventListener('click', () => {
      toggleToolsPopover(false);
      const q = state.board && state.board.question;
      if (q && q.has_reference_solution) {
        state.solutionRevealed = true;
        renderCompanionFeed();
      } else {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 4 });
      }
    });

    const renderChatAttachmentUI = () => {
      const att = state.chatAttachment;
      if (!els.askAttachment) return;
      if (!att) {
        els.askAttachment.hidden = true;
        if (els.askAttachPreview) els.askAttachPreview.removeAttribute('src');
        return;
      }
      els.askAttachment.hidden = false;
      if (els.askAttachPreview) els.askAttachPreview.src = att.dataUrl;
      const stickersEnabled = isCompanionStickersEnabled();
      if (els.askAttachTeachBtn) {
        els.askAttachTeachBtn.hidden = !stickersEnabled;
        els.askAttachTeachBtn.classList.toggle('is-active', Boolean(stickersEnabled && att.teachSticker));
        els.askAttachTeachBtn.setAttribute('aria-pressed', String(Boolean(stickersEnabled && att.teachSticker)));
      }
      if (els.askAttachHint) {
        els.askAttachHint.textContent = stickersEnabled
          ? (att.teachSticker
              ? '发给她就会记住并用上这张表情包'
              : '直接发图聊天（点上方可教她收为表情包）')
          : '发送图片，陪你一起看图解答';
      }
    };

    const clearChatAttachment = () => {
      state.chatAttachment = null;
      renderChatAttachmentUI();
    };

    const attachChatImageFile = (file) => {
      if (!file) return;
      const mime = String(file.type || '').toLowerCase();
      if (!/^image\/(png|gif|webp|jpeg|jpg)$/.test(mime)) {
        showToast(
          isCompanionStickersEnabled() ? '仅支持 PNG、GIF、WebP 或 JPG 图片/表情包' : '仅支持 PNG、GIF、WebP 或 JPG 图片',
          'error',
          2600,
        );
        return;
      }
      if (file.size > 4 * 1024 * 1024) {
        showToast('单张聊天图片不能超过 4 MB', 'error', 2600);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        if (!dataUrl.startsWith('data:image/')) return;
        const isAnimatedLike = mime === 'image/gif' || mime === 'image/webp';
        const setAttachment = (autoTeach) => {
          state.chatAttachment = {
            dataUrl,
            teachSticker: Boolean(isCompanionStickersEnabled() && autoTeach),
            isAnimated: isAnimatedLike,
            name: String(file.name || ''),
          };
          renderChatAttachmentUI();
          if (els.askInput) els.askInput.focus();
        };
        if (!isCompanionStickersEnabled()) {
          setAttachment(false);
          return;
        }
        if (isAnimatedLike) {
          setAttachment(true);
          return;
        }
        // 静态小方图（常见表情包尺寸）自动高亮「收为表情包」，宽幅题目截图默认不勾
        const probe = new Image();
        probe.onload = () => {
          const ratio = probe.width && probe.height ? Math.max(probe.width, probe.height) / Math.min(probe.width, probe.height) : 2;
          const looksLikeSticker = probe.width <= 540 && probe.height <= 540 && ratio <= 1.45;
          setAttachment(looksLikeSticker);
        };
        probe.onerror = () => setAttachment(false);
        probe.src = dataUrl;
      };
      reader.readAsDataURL(file);
    };

    if (els.askImageBtn && els.askImageInput) {
      els.askImageBtn.addEventListener('click', () => els.askImageInput.click());
      els.askImageInput.addEventListener('change', () => {
        const file = els.askImageInput.files && els.askImageInput.files[0];
        if (file) attachChatImageFile(file);
        els.askImageInput.value = '';
      });
    }
    if (els.askAttachTeachBtn) {
      els.askAttachTeachBtn.addEventListener('click', () => {
        if (!isCompanionStickersEnabled() || !state.chatAttachment) return;
        state.chatAttachment.teachSticker = !state.chatAttachment.teachSticker;
        renderChatAttachmentUI();
      });
    }
    if (els.askAttachClearBtn) {
      els.askAttachClearBtn.addEventListener('click', clearChatAttachment);
    }

    // Native sizing also follows changes to the sidebar width and zoom.
    // Older WebViews still need a measurement. CSS sets the whole-line limits.
    const nativeAskSizing = window.CSS?.supports?.('field-sizing', 'content');
    const autoGrowAskInput = () => {
      const input = els.askInput;
      if (!input || nativeAskSizing) return;
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;
    };
    if (!nativeAskSizing && typeof ResizeObserver === 'function') {
      let lastWidth = 0;
      const observer = new ResizeObserver(([entry]) => {
        const width = entry.contentRect.width;
        if (width === lastWidth) return;
        lastWidth = width;
        if (width > 0) autoGrowAskInput();
      });
      observer.observe(els.composerBox);
    }
    const sendQuestion = (detailed = false) => {
      const text = String(els.askInput.value || '');
      const att = state.chatAttachment;
      if ((!text.trim() && !att && !detailed) || !state.board) return;
      if (text.length > 200000) {
        showToast('这段原话超过 20 万字，请分段发送。内容已保留在输入框。', 'error');
        return;
      }
      els.askInput.value = '';
      autoGrowAskInput();
      const q = state.chatQuote;
      clearChatQuote();
      clearChatAttachment();
      const wantsTeach = Boolean(
        isCompanionStickersEnabled() &&
          att &&
          (att.teachSticker || /表情包|收下|学会|以后.*发这个|存下来/.test(text)),
      );
      void requestCompanionCheck({
        trigger: 'user_question',
        hintLevel: 2,
        userMessage: text, detailed,
        userImageDataUrl: att ? att.dataUrl : '',
        quotedTipId: q?.tipId || '',
        quotedText: q?.text || '',
        teachSticker: wantsTeach,
      });
    };
    els.askSendBtn.addEventListener('click', () => sendQuestion());
    setupTutorOptions(sendQuestion);
    els.askInput.addEventListener('input', autoGrowAskInput);
    els.askInput.addEventListener('paste', (evt) => {
      const items = evt.clipboardData && evt.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === 'file' && String(item.type || '').startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            evt.preventDefault();
            evt.stopPropagation();
            attachChatImageFile(file);
            return;
          }
        }
      }
    });
    if (els.composerBox) {
      els.composerBox.addEventListener('dragover', (evt) => {
        if (evt.dataTransfer && Array.from(evt.dataTransfer.types || []).includes('Files')) {
          evt.preventDefault();
          els.composerBox.classList.add('is-dragover');
        }
      });
      els.composerBox.addEventListener('dragleave', () => {
        els.composerBox.classList.remove('is-dragover');
      });
      els.composerBox.addEventListener('drop', (evt) => {
        els.composerBox.classList.remove('is-dragover');
        const files = evt.dataTransfer && evt.dataTransfer.files;
        if (!files || !files.length) return;
        const imgFile = Array.from(files).find((f) => String(f.type || '').startsWith('image/'));
        if (imgFile) {
          evt.preventDefault();
          evt.stopPropagation();
          attachChatImageFile(imgFile);
        }
      });
    }
    els.askInput.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === 'Enter' && !evt.shiftKey) {
        evt.preventDefault();
        sendQuestion();
      }
    });

    const releaseTempHoldTool = ({ force = false } = {}) => {
      const kh = state.keyHold;
      if (!kh.tempTool || !kh.prevTool) {
        kh.tempTool = null;
        kh.prevTool = null;
        kh.holdKey = null;
        return;
      }
      const heldMs = Date.now() - (kh.holdStartedAt || 0);
      const isSpace = kh.holdKey === ' ';
      const shouldBounceBack = force || isSpace || heldMs >= 230;
      const restore = kh.prevTool;
      const stayedTool = kh.tempTool;
      kh.tempTool = null;
      kh.prevTool = null;
      kh.holdKey = null;
      kh.holdStartedAt = 0;
      if (shouldBounceBack) {
        selectTool(restore, { temporary: false, persistPen: false });
      } else if (isPenCycleTool(stayedTool) && state.activeTool === stayedTool) {
        // 轻点 L 转为常驻激光，此时才记入 lastPenTool 并持久化
        state.lastPenTool = stayedTool;
        writePref(STORAGE_KEYS.activePenTool, stayedTool);
        syncCurrentPenUI();
      }
    };

    document.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === 'Shift') state.keyHold.shift = true;
      if (evt.key === 'Alt') state.keyHold.alt = true;
      if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === 's') {
        evt.preventDefault();
        evt.stopPropagation();
        void saveCurrentBoard({ silent: false });
        return;
      }
      if (evt.key === 'Escape') {
        if (state.chatQuote) {
          clearChatQuote();
        }
        if (state.selectedSharedNodeId) {
          state.selectedSharedNodeId = null;
          hideSharedNodeSplitPill();
        }
        if (document.activeElement === els.askInput) {
          els.askInput.blur();
        }
        toggleShortcutsModal(false);
        closeToolPopover();
        cancelParametricHandleDrag();
        state.activeParamShapeEntry = null;
        cancelShapeDrag();
        clearArmedShapeMove();
        cancelPhotoManipulations();
        hideCardFigBar();
        clearCanvasImageOverlay();
        hideAxesPrompt();
        hideSnapPill();
        closeAidsMenu();
        toggleAvatarPopover(false);
        toggleBrainDrawer(false);
        const toolsWasOpen = Boolean(els.toolsPopover && !els.toolsPopover.hidden);
        const focusInTools = Boolean(toolsWasOpen && els.toolsPopover.contains(document.activeElement));
        toggleToolsPopover(false);
        if (focusInTools) els.toolsToggleBtn?.focus();
        if (!els.exportMenu.hidden) {
          els.exportMenu.hidden = true;
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        return;
      }
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;

      const hasBlockingWhiteboardOverlay = () => {
        if (els.shortcutsModal && !els.shortcutsModal.hidden) return true;
        if (els.toolsPopover && !els.toolsPopover.hidden) return true;
        if (els.toolPopover && !els.toolPopover.hidden) return true;
        if (els.aidsPopover && !els.aidsPopover.hidden) return true;
        if (els.avatarPopover && !els.avatarPopover.hidden) return true;
        if (els.brainPopover && !els.brainPopover.hidden) return true;
        if (els.exportMenu && !els.exportMenu.hidden) return true;
        return Boolean(document.querySelector('[role="dialog"]:not([hidden]), dialog[open]'));
      };
      const triggerCompanionTipShortcut = (action) => {
        const feed = els.companionFeed;
        if (!feed) return false;
        const buttons = Array.from(feed.querySelectorAll(`[data-wb-tip-action="${action}"]`)).filter((btn) => {
          if (btn.disabled || btn.hidden) return false;
          const rects = typeof btn.getClientRects === 'function' ? btn.getClientRects() : null;
          return rects ? rects.length > 0 : btn.offsetParent !== null;
        });
        const target = buttons[buttons.length - 1];
        if (!target) return false;
        target.click();
        return true;
      };

      const consume = () => {
        evt.preventDefault();
        evt.stopPropagation();
      };

      // Delete / Backspace 删除当前套索选区或已选中的独立照片
      if (evt.key === 'Delete' || evt.key === 'Backspace') {
        if (state.activeTool === 'select') {
          const elems = getActiveSelectedElements();
          if (elems.length && state.editor && window.jsdraw?.Erase) {
            consume();
            state.editor.dispatch(new window.jsdraw.Erase(elems));
            state.tools.select?.clearSelection?.();
            hideLassoMagicBar();
            return;
          }
        } else if (
          state.activeImageOverlay?.showPill &&
          state.activeImageOverlay.element &&
          state.editor &&
          window.jsdraw?.Erase
        ) {
          consume();
          const targetEl = state.activeImageOverlay.element;
          state.suppressStrokeTelemetry = true;
          try {
            state.editor.dispatch(new window.jsdraw.Erase([targetEl]));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          clearCanvasImageOverlay();
          showToast('已删除图片（Ctrl+Z 可恢复）', 'info', 1800);
          return;
        }
      }

      // #86: 套索选区 Ctrl+C / Ctrl+X / Ctrl+D 与 Ctrl+0 适应视野
      if ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey) {
        const ctrlKey = evt.key.toLowerCase();
        if (ctrlKey === '0') {
          consume();
          fitAllContentToView({ fromShortcut: true });
          return;
        }
        if (ctrlKey === 'c') {
          const elems = getActiveSelectedElements();
          if (elems.length) {
            consume();
            copyElementsToCanvasClipboard(elems);
            return;
          }
        }
        if (ctrlKey === 'x') {
          const elems = getActiveSelectedElements();
          if (elems.length && state.editor && window.jsdraw?.Erase) {
            consume();
            if (copyElementsToCanvasClipboard(elems)) {
              state.editor.dispatch(new window.jsdraw.Erase(elems));
              state.tools.select?.clearSelection?.();
              hideLassoMagicBar();
              showToast(`已剪切 ${elems.length} 项，按 Ctrl+V 粘贴`, 'info', 1800);
            }
            return;
          }
        }
        if (ctrlKey === 'd') {
          const elems = getActiveSelectedElements();
          if (elems.length) {
            consume();
            duplicateSelectedElementsOffset(elems);
            return;
          }
        }
      }

      if (!evt.ctrlKey && !evt.metaKey && !evt.altKey) {
        if (evt.key === '?' || (evt.shiftKey && evt.key === '/')) {
          consume();
          toggleShortcutsModal();
          return;
        }
        if (evt.key === ' ' && !evt.repeat) {
          consume();
          if (state.activeTool !== 'pan' && !state.keyHold.tempTool) {
            state.keyHold.prevTool = state.activeTool;
            state.keyHold.tempTool = 'pan';
            state.keyHold.holdKey = ' ';
            state.keyHold.holdStartedAt = Date.now();
            selectTool('pan', { temporary: true });
          }
          return;
        }
        const lower = evt.key.toLowerCase();
        if (lower === 'x') {
          consume();
          cyclePenTool(evt.shiftKey ? -1 : 1, { showHud: true });
          return;
        }
        if (lower === '1') { consume(); selectTool('pen-0', { announce: true }); return; }
        if (lower === '2') { consume(); selectTool('pen-1', { announce: true }); return; }
        if (lower === '3') { consume(); selectTool('pen-2', { announce: true }); return; }
        if (lower === '4') { consume(); selectTool('pen-3', { announce: true }); return; }
        if (lower === '5') { consume(); selectTool('pen-4', { announce: true }); return; }
        if ((lower === 'l' || lower === 'e') && !evt.repeat) {
          consume();
          const targetTool = lower === 'l' ? 'laser' : 'eraser';
          if (state.activeTool !== targetTool && !state.keyHold.tempTool) {
            state.keyHold.prevTool = state.activeTool;
            state.keyHold.tempTool = targetTool;
            state.keyHold.holdKey = lower;
            state.keyHold.holdStartedAt = Date.now();
          }
          selectTool(targetTool, { temporary: true });
          return;
        }
        if (lower === 's') { consume(); selectTool('select'); return; }
        if (lower === 'i') { consume(); selectTool('space'); return; }
        if (lower === 't') { consume(); selectTool('text'); return; }
        if (lower === 'h') { consume(); selectTool('pan'); return; }
        if (lower === 'd') { consume(); toggleActivePenDashed(); return; }
        if (lower === '[') { consume(); adjustActivePenThickness(-1); return; }
        if (lower === ']') { consume(); adjustActivePenThickness(1); return; }
        if (lower === 'r') { consume(); toggleRuler(); return; }
        if (lower === 'm') { consume(); toggleCurtain(); return; }
        if ((lower === 'q' || lower === 'w') && !evt.repeat && !evt.shiftKey && !hasBlockingWhiteboardOverlay()) {
          if (triggerCompanionTipShortcut(lower === 'q' ? 'primary' : 'later')) {
            consume();
            return;
          }
        }
        if (lower === 'c') {
          consume();
          focusAskInput();
          return;
        }
      }
      const isPrevQuestionKey =
        ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && (evt.key === 'PageUp' || evt.key === 'ArrowLeft' || evt.key === ',')) ||
        (!evt.ctrlKey && !evt.metaKey && evt.altKey && !evt.shiftKey && (evt.key === 'ArrowLeft' || evt.key === 'ArrowUp')) ||
        ((evt.ctrlKey || evt.metaKey) && evt.altKey && !evt.shiftKey && evt.key === 'ArrowUp');
      const isNextQuestionKey =
        ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && (evt.key === 'PageDown' || evt.key === 'ArrowRight' || evt.key === '.')) ||
        (!evt.ctrlKey && !evt.metaKey && evt.altKey && !evt.shiftKey && (evt.key === 'ArrowRight' || evt.key === 'ArrowDown')) ||
        ((evt.ctrlKey || evt.metaKey) && evt.altKey && !evt.shiftKey && evt.key === 'ArrowDown');
      if (state.questionQueue.length > 1 && (isPrevQuestionKey || isNextQuestionKey)) {
        consume();
        if (isPrevQuestionKey) {
          if (state.questionIndex > 0) {
            state.questionIndex -= 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          } else {
            showToast('已经是本组第 1 题', 'info', 1400);
          }
        } else if (state.questionIndex < state.questionQueue.length - 1) {
          state.questionIndex += 1;
          void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
        } else {
          showToast('已经是本组最后 1 题', 'info', 1400);
        }
      }
    }, true);

    document.addEventListener('keyup', (evt) => {
      if (evt.key === 'Shift') state.keyHold.shift = false;
      if (evt.key === 'Alt') state.keyHold.alt = false;
      const lower = evt.key === ' ' ? ' ' : evt.key.toLowerCase();
      if (state.keyHold.holdKey && lower === state.keyHold.holdKey) {
        releaseTempHoldTool({ force: false });
      }
    });

    window.addEventListener('blur', () => {
      state.keyHold.shift = false;
      state.keyHold.alt = false;
      state.isStrokeActive = false;
      els.canvasStage?.classList.remove('is-ink-drawing');
      if (state.pendingPenSwitch) flushPendingPenCycle();
      cancelShapeDrag();
      cancelPhotoManipulations();
      if (state.keyHold.holdKey === ' ') releaseTempHoldTool({ force: true });
    });

    window.addEventListener('resize', () => {
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextW > 0 && Math.abs(nextW - (state.lastStageWidth || 0)) >= 4) {
        const prevW = state.lastStageWidth || nextW;
        state.lastStageWidth = nextW;
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
      }
      resizeLaserCanvas();
      if (state.axesPrompt?.visible) positionAxesPrompt();
      if (state.armedShapeMoveEntry || (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden)) {
        ensureLaserLoop();
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncPhotoOverlays();
      if (state.lassoBarVisible) syncLassoMagicBar();
    });

    // A clean return stays on the normal navigation path. On a dirty return
    // wait for the local PUT, then replay the original, validated back action.
    const backLink = $('wbBackLink');
    let returning = false;
    backLink?.addEventListener('click', async (event) => {
      if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey || event.button !== 0) return;
      if (!state.dirty && !departures.size && !boardWrites.size) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (returning) return;
      returning = true;
      const target = state.board?.id;
      try {
        if (state.dirty) flushDirtyBoardInBackground();
        setSaveBadge('正在保存…', 'dirty');
        await Promise.allSettled([...boardWrites.values()]);
        if (target !== state.board?.id) return;
        if (state.dirty || departures.size || boardWrites.size) {
          setSaveBadge('仍有未保存的板书', 'error');
          showToast('仍有板书未保存，请检查并重试。已留在白板。', 'error');
          return;
        }
        setSaveBadge('已保存', 'clean');
        backLink.click();
      } catch (err) {
        showToast(err.message || '保存失败，已留在当前页', 'error');
      } finally {
        returning = false;
      }
    }, true);
    window.addEventListener('beforeunload', (evt) => {
      if (state.dirty || departures.size || boardWrites.size) {
        evt.preventDefault();
        evt.returnValue = '';
      }
    });
  }

  async function init() {
    els.toolDock = $('wbToolDock');
    els.aidsMenuWrap = $('wbAidsMenuWrap');
    els.aidsMenuBtn = $('wbAidsMenuBtn');
    els.aidsPopover = $('wbAidsPopover');
    els.aidsActiveDot = $('wbAidsActiveDot');
    els.undoBtn = $('wbUndoBtn');
    els.redoBtn = $('wbRedoBtn');
    els.insertImageBtn = $('wbInsertImageBtn');
    els.insertImageInput = $('wbInsertImageInput');
    els.cyclePenBtn = $('wbCyclePenBtn');
    els.currentPenPill = $('wbCurrentPenPill');
    els.currentPenSwatch = $('wbCurrentPenSwatch');
    els.currentPenName = $('wbCurrentPenName');
    els.currentPenIndex = $('wbCurrentPenIndex');
    els.penHud = $('wbPenHud');
    els.penHudSwatch = $('wbPenHudSwatch');
    els.penHudLabel = $('wbPenHudLabel');
    els.penHudIndex = $('wbPenHudIndex');
    els.toolAnnouncer = $('wbToolAnnouncer');
    els.toolPopover = $('wbToolPopover');
    els.popoverArrow = $('wbPopoverArrow');
    els.popPen = $('wbPopPen');
    els.popColors = $('wbPopColors');
    els.popStrokePath = $('wbPopStrokePath');
    els.popSizeSlider = $('wbPopSizeSlider');
    els.popSizeValue = $('wbPopSizeValue');
    els.popShapes = $('wbPopShapes');
    els.popSolidShapes = $('wbPopSolidShapes');
    els.popNibRow = $('wbPopNibRow');
    els.popNib = $('wbPopNib');
    els.popLineStyle = $('wbPopLineStyle');
    els.popStabBtn = $('wbPopStabBtn');
    els.popAutoShapeBtn = $('wbPopAutoShapeBtn');
    els.popScratchBtn = $('wbPopScratchBtn');
    els.popSnapBtn = $('wbPopSnapBtn');
    els.popGridSnapBtn = $('wbPopGridSnapBtn');
    els.popPressureBtn = $('wbPopPressureBtn');
    els.popVelocityPressureBtn = $('wbPopVelocityPressureBtn');
    els.popPressureCurveRow = $('wbPopPressureCurveRow');
    els.popPressureCurve = $('wbPopPressureCurve');
    els.stylusStatusBar = $('wbStylusStatusBar');
    els.stylusStatusText = $('wbStylusStatusText');
    els.stylusMeterFill = $('wbStylusMeterFill');
    els.popHoldDelayRow = $('wbPopHoldDelayRow');
    els.popHoldDelay = $('wbPopHoldDelay');
    els.popLaser = $('wbPopLaser');
    els.popLaserMode = $('wbPopLaserMode');
    els.popLaserColors = $('wbPopLaserColors');
    els.popSpace = $('wbPopSpace');
    els.popEraser = $('wbPopEraser');
    els.popEraserMode = $('wbPopEraserMode');
    els.popEraserSlider = $('wbPopEraserSlider');
    els.popEraserValue = $('wbPopEraserValue');
    els.clearCanvasBtn = $('wbClearCanvasBtn');
    els.popSelect = $('wbPopSelect');
    els.popSelectMode = $('wbPopSelectMode');
    els.popText = $('wbPopText');
    els.popTextColors = $('wbPopTextColors');
    els.popTextSizes = $('wbPopTextSizes');
    els.rulerBtn = $('wbRulerBtn');
    els.curtainBtn = $('wbCurtainBtn');
    els.laserCanvas = $('wbLaserCanvas');
    els.ruler = $('wbRuler');
    els.rulerAngle = $('wbRulerAngle');
    els.rulerCloseBtn = $('wbRulerCloseBtn');
    els.spaceGuide = $('wbSpaceGuide');
    els.spaceBand = els.spaceGuide ? els.spaceGuide.querySelector('.wb-space-band') : null;
    els.spaceLine = els.spaceGuide ? els.spaceGuide.querySelector('.wb-space-line') : null;
    els.spaceBadge = $('wbSpaceBadge');
    els.snapPill = $('wbSnapPill');
    els.snapPillLabel = $('wbSnapPillLabel');
    els.axesPrompt = $('wbAxesPrompt');
    els.lassoBar = $('wbLassoBar');
    els.cardFigHandle = $('wbCardFigHandle');
    els.cardFigBar = $('wbCardFigBar');
    els.cardFigSizeLabel = $('wbCardFigSizeLabel');
    els.cardFigPresetBtn = $('wbCardFigPresetBtn');
    els.imageFrame = $('wbImageFrame');
    els.imagePill = $('wbImagePill');
    els.imagePillLabel = $('wbImagePillLabel');
    els.imageSizeLabel = $('wbImageSizeLabel');
    els.photoResizePreview = $('wbPhotoResizePreview');
    els.photoResizeBadge = $('wbPhotoResizeBadge');
    els.popoverFigSizeRow = $('wbPopoverFigSizeRow');
    els.popoverFigSizeSeg = $('wbPopoverFigSizeSeg');
    els.curtain = $('wbCurtain');
    els.curtainGrip = $('wbCurtainGrip');
    els.curtainFlipBtn = $('wbCurtainFlipBtn');
    els.curtainCloseBtn = $('wbCurtainCloseBtn');
    els.fitViewBtn = $('wbFitViewBtn');
    els.shortcutsBtn = $('wbShortcutsBtn');
    els.shortcutsModal = $('wbShortcutsModal');
    els.shortcutsCloseBtn = $('wbShortcutsCloseBtn');
    els.headerTitle = $('wbHeaderTitle');
    els.questionToggleBtn = $('wbQuestionToggleBtn');
    els.questionCaret = $('wbQuestionCaret');
    els.questionNav = $('wbQuestionNav');
    els.prevQuestionBtn = $('wbPrevQuestionBtn');
    els.nextQuestionBtn = $('wbNextQuestionBtn');
    els.questionCounter = $('wbQuestionCounter');
    els.boardSelect = $('wbBoardSelect');
    els.newBoardBtn = $('wbNewBoardBtn');
    els.paperSegmented = $('wbPaperSegmented');
    els.stylusSettingsBtn = $('wbStylusSettingsBtn');
    els.palmRejectBtn = $('wbPalmRejectBtn');
    els.palmRejectState = $('wbPalmRejectState');
    els.saveBadge = $('wbSaveBadge');
    els.saveBtn = $('wbSaveBtn');
    els.exportMenuBtn = $('wbExportMenuBtn');
    els.exportMenu = $('wbExportMenu');
    els.exportPngBtn = $('wbExportPngBtn');
    els.exportSvgBtn = $('wbExportSvgBtn');
    els.saveSolutionImgBtn = $('wbSaveSolutionImgBtn');
    els.deleteBoardBtn = $('wbDeleteBoardBtn');
    els.insertImageBtn = $('wbInsertImageBtn');
    els.lanReadOnlyBar = $('wbLanReadOnlyBar');
    els.lanReadOnlyText = $('wbLanReadOnlyText');
    els.lanNewDraftBtn = $('wbLanNewDraftBtn');
    els.toggleCompanionBtn = $('wbToggleCompanionBtn');
    els.closeCompanionBtn = $('wbCloseCompanionBtn');
    els.topCompanionDot = $('wbTopCompanionDot');
    els.questionBar = $('wbQuestionBar');
    els.questionNumberChip = $('wbQuestionNumberChip');
    els.questionTypeChip = $('wbQuestionTypeChip');
    els.questionSource = $('wbQuestionSource');
    els.stampQuestionBtn = $('wbStampQuestionBtn');
    els.collapseQuestionBtn = $('wbCollapseQuestionBtn');
    els.stemContent = $('wbStemContent');
    els.optionsGrid = $('wbOptionsGrid');
    els.figuresStrip = $('wbFiguresStrip');
    els.canvasStage = $('wbCanvasStage');
    els.syncBar = $('wbSyncBar');
    els.canvasHost = $('wbCanvasHost');
    els.cueOverlay = $('wbCueOverlay');
    els.pinLayer = $('wbPinLayer');
    els.resizer = $('wbResizer');
    els.companionPanel = $('wbCompanionPanel');
    els.companionDivider = $('wbCompanionDivider');
    els.discoverySlot = $('wbCompanionDiscoverySlot');
    els.companionSettingsBtn = $('wbCompanionSettingsBtn');
    els.companionDot = $('wbCompanionDot');
    els.snoozeBtn = $('wbSnoozeBtn');
    els.companionModeSeg = $('wbCompanionModeSeg');
    els.doneCheckBtn = $('wbDoneCheckBtn');
    els.toolsToggleBtn = $('wbToolsToggleBtn');
    els.toolsPopover = $('wbToolsPopover');
    els.manualCheckBtn = $('wbManualCheckBtn');
    els.rhythmPhase = $('wbRhythmPhase');
    els.strokeMetric = $('wbStrokeMetric');
    els.timerMetric = $('wbTimerMetric');
    els.avatarBtn = $('wbAvatarBtn');
    els.heroAvatarSvg = $('wbHeroAvatarSvg');
    els.heroAvatarImg = $('wbHeroAvatarImg');
    els.avatarFileInput = $('wbAvatarFileInput');
    els.avatarPopover = $('wbAvatarPopover');
    els.avatarModeBadge = $('wbAvatarModeBadge');
    els.uploadAvatarBtn = $('wbUploadAvatarBtn');
    els.resetAvatarBtn = $('wbResetAvatarBtn');
    els.personaPill = $('wbPersonaPill');
    els.personaPillText = $('wbPersonaPillText');
    els.brainBtn = $('wbBrainBtn');
    els.brainPillText = $('wbBrainPillText');
    els.brainPopover = $('wbBrainPopover');
    els.brainDualSeg = $('wbBrainDualSeg');
    els.brainFastSection = $('wbBrainFastSection');
    els.brainFastModeSeg = $('wbBrainFastModeSeg');
    els.brainFastAutoNote = $('wbBrainFastAutoNote');
    els.brainFastCustomBox = $('wbBrainFastCustomBox');
    els.brainFastProvider = $('wbBrainFastProvider');
    els.brainFastModelSelect = $('wbBrainFastModelSelect');
    els.brainFastModel = $('wbBrainFastModel');
    els.brainFastStatus = $('wbBrainFastStatus');
    els.brainFastTestBtn = $('wbBrainFastTestBtn');
    els.brainFastSaveBtn = $('wbBrainFastSaveBtn');
    els.brainSlowSection = $('wbBrainSlowSection');
    els.brainSlowBadge = $('wbBrainSlowBadge');
    els.brainSlowProvider = $('wbBrainSlowProvider');
    els.brainSlowModelSelect = $('wbBrainSlowModelSelect');
    els.brainSlowModel = $('wbBrainSlowModel');
    els.brainSlowStatus = $('wbBrainSlowStatus');
    els.brainSlowTestBtn = $('wbBrainSlowTestBtn');
    els.monitorLink = $('wbMonitorLink');
    els.progressFill = $('wbProgressFill');
    els.apiNotice = $('wbApiNotice');
    els.apiNoticeText = $('wbApiNoticeText');
    els.companionFeed = $('wbCompanionFeed');
    els.revealSolutionBtn = $('wbRevealSolutionBtn');
    els.composerBox = $('wbComposerBox');
    els.askQuote = $('wbAskQuote');
    els.askQuoteText = $('wbAskQuoteText');
    els.askQuoteClearBtn = $('wbAskQuoteClearBtn');
    if (els.askQuoteClearBtn) {
      els.askQuoteClearBtn.addEventListener('click', clearChatQuote);
    }
    els.askAttachment = $('wbAskAttachment');
    els.askAttachPreview = $('wbAskAttachPreview');
    els.askAttachTeachBtn = $('wbAskAttachTeachBtn');
    els.askAttachHint = $('wbAskAttachHint');
    els.askAttachClearBtn = $('wbAskAttachClearBtn');
    els.askImageInput = $('wbAskImageInput');
    els.askImageBtn = $('wbAskImageBtn');
    els.askInput = $('wbAskInput');
    els.askSendBtn = $('wbAskSendBtn');
    els.tooltip = $('wbTooltip');
    els.toast = $('wbToast');

    state.monitor = window.WhiteboardCompanion.createCompanionMonitor();
    state.palmReject = readPref(STORAGE_KEYS.palmReject, '0') === '1';
    state.paperStyle = readPref(STORAGE_KEYS.paperStyle, 'blank');
    state.gridSnap = readPref(STORAGE_KEYS.gridSnap, '0') === '1';
    const savedCardFigW = Number(readPref(STORAGE_KEYS.cardFigureWidth, String(CARD_FIGURE_WIDTH_DEFAULT)));
    if (Number.isFinite(savedCardFigW) && savedCardFigW >= CARD_FIGURE_WIDTH_MIN && savedCardFigW <= CARD_FIGURE_WIDTH_MAX) {
      state.cardFigureWidth = Math.round(savedCardFigW);
    }
    syncAvatarUI();
    try {
      setCompanionMode(readPref(STORAGE_KEYS.companionMode, 'manual'));
    } catch (_) {
      /* never block board loading if companion stub differs */
    }
    // 默认无侧栏全宽画布；仅在确认伴学插件已安装并启用后再展开侧栏
    toggleCompanionPanel(false, { persist: false });

    window.TugWhiteboardHost = {
      captureSnapshot: (opts) => captureViewportSnapshotForCompanion(opts || {}),
      getQuestionMeta: () => state.board?.question || null,
      isCompanionActive: () => Boolean(state.companionPluginActive),
      openCompanionSettings: () => {
      void ensureCompanionPluginSettingsLoaded().then((mod) => mod?.openModal?.());
    },
      refreshPluginState: () => refreshCompanionApiStatus(),
    };

    loadSavedPenConfigs();
    syncAllPenBarSamples();
    syncCurrentPenUI();
    applyPaperStyle(state.paperStyle || 'blank', { persist: false, applyToEditor: false });
    // #91: 注册全站统一撤销服务作用域适配器（js-draw editor.history → UndoService）
    if (window.Undo && typeof window.Undo.scope === 'function') {
      const wbUndo = window.Undo.scope('whiteboard');
      wbUndo.registerAdapter({
        priority: 10,
        isActive: () => Boolean(state.editor && state.editor.history),
        canUndo: () => Boolean(state.editor?.history && state.editor.history.undoStackSize > 0),
        canRedo: () => Boolean(state.editor?.history && state.editor.history.redoStackSize > 0),
        peekUndoLabel: () => '白板绘图',
        peekRedoLabel: () => '白板绘图',
        undo: () => {
          if (!state.editor?.history || state.editor.history.undoStackSize <= 0) return false;
          state.editor.history.undo();
          syncUndoRedoButtons();
          return true;
        },
        redo: () => {
          if (!state.editor?.history || state.editor.history.redoStackSize <= 0) return false;
          state.editor.history.redo();
          syncUndoRedoButtons();
          return true;
        },
      });
      window.Undo.activeScope = 'whiteboard';
    }
    bindEvents();
    window.NavReturn?.capture?.();
    window.NavReturn?.bindBackLinks?.(document);
    if (window.NavReturn?.wasInvalidParamRejected?.()) {
      showToast('检测到非法的返回链接参数，已自动回退到题库工作台', 'info', 3600);
    }
    window.addEventListener('popstate', () => {
      const nextParams = new URLSearchParams(window.location.search);
      const nextBoardId = (nextParams.get('board') || '').trim();
      if (nextBoardId && nextBoardId !== state.board?.id) {
        state._hydratingFromPopstate = true;
        void loadBoardById(nextBoardId).finally(() => {
          state._hydratingFromPopstate = false;
        });
      }
    });
    wbPerf.mark('wb:dom:ready');
    initArchiveRuntime();
    if (isLanDevice()) {
      // 局域网设备上移除仅限本机的入口，避免出现点击必 403 的按钮噪音。
      els.deleteBoardBtn?.remove();
      els.saveSolutionImgBtn?.remove();
      document.querySelector('[data-lasso-action="save-solution-fig"]')?.remove();
      applyCompanionPluginAvailability(false);
    }
    syncLanReadOnlyUI();

    // #95 B: 壳与数据分离 —— 首帧前立刻挂好空画布壳体与纸面背景，不等网络往返
    mountEditor();
    requestAnimationFrame(() => {
      wbPerf.mark('wb:first:frame');
    });

    // #95 D: 非关键交互（激光/直尺/伴学健康探测/手势追踪/辅助浮层）推到首帧之后空闲期执行，延后不丢失
    scheduleIdleTask(() => {
      setupGlobalTooltip();
      setupResizer();
      setupLaserPointer();
      setupInsertSpaceOverlay();
      setupVirtualRuler();
      setupClassroomCurtain();
      setupLassoMagicBar();
      setupPhotoResizeInteractions();
      setupQuestionMarkGestureTracker();
      if (!isLanDevice()) {
        startCompanionTicker();
        void refreshCompanionApiStatus();
      }
    }, { timeout: 600, fallbackDelay: 32 });

    const params = new URLSearchParams(window.location.search);
    const boardId = (params.get('board') || '').trim();
    const qidsRaw = (params.get('qids') || '').trim();
    const qid = (params.get('qid') || params.get('publication_id') || '').trim();
    const qqueueMode = (params.get('qqueue') || '').trim();
    const forceNew = params.get('new') === '1';

    if (qqueueMode === 'session') {
      try {
        const rawQueue = sessionStorage.getItem('tiyouju_wb_pending_queue_v1') || '';
        const parsedQueue = rawQueue ? JSON.parse(rawQueue) : [];
        if (Array.isArray(parsedQueue) && parsedQueue.length > 0) {
          state.questionQueue = parsedQueue.map((s) => String(s || '').trim()).filter(Boolean);
        }
      } catch (_) {
        /* ignore corrupted session queue */
      }
    }
    if (state.questionQueue.length === 0) {
      if (qidsRaw) {
        state.questionQueue = qidsRaw.split(',').map((s) => s.trim()).filter(Boolean);
      } else if (qid) {
        state.questionQueue = [qid];
      }
    }
    if (qid && state.questionQueue.length > 0) {
      const idx = state.questionQueue.indexOf(qid);
      if (idx >= 0) state.questionIndex = idx;
    }

    try {
      if (boardId) {
        await loadBoardById(boardId);
      } else if (state.questionQueue.length > 0) {
        await openOrCreateForQuestion(state.questionQueue[0], { forceNew });
      } else {
        // 打开最近的自由白板，如果没有则新建一张
        const list = await apiJson('/api/whiteboards?standalone=1');
        if (Array.isArray(list.boards) && list.boards.length > 0 && !forceNew) {
          await loadBoardById(list.boards[0].id);
        } else if (isLanDevice() && !isLanWriteEnabled()) {
          syncLanReadOnlyUI();
          setSaveBadge('暂无白板（只读）', 'clean');
          showToast('目前还没有自由白板；如需新建并手写，请在电脑端开启「局域网手写协作」。', 'info', 4200);
        } else {
          await openOrCreateForQuestion(null, { forceNew: true });
        }
      }
    } catch (err) {
      setSaveBadge('载入失败', 'error');
      showToast(err.message || '打开白板失败', 'error', 4000);
    }
  }

  window.WhiteboardFigures = {
    formatQuestionFigureLabel,
    parseQuestionFigureLabel,
    computeFigureAnchorSnap,
    computeFigureDisplayDimensions,
    serializeBoardSceneJson,
    hydrateEditorFromSceneJson,
  };

  document.addEventListener('DOMContentLoaded', () => {
    void init();
  });
})();
