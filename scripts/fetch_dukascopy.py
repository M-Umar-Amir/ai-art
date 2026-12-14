# Minute candles from Dukascopy's public historical datafeed (the free history their own web tools serve), for the
# M15 scalping lab: gold, silver, Nasdaq 100, WTI crude, Bitcoin. Bid prices; XM's spread is added in the lab.
# One file per market: data/duka/<MKT>_1m.f64 = float64 rows [t_ms, open, high, low, close, volume], oldest first.
# Closed-market minutes (no volume, flat) are dropped. Usage: python -I fetch_dukascopy.py <ml-lab dir> <from YYYY-MM-DD> <to YYYY-MM-DD>
import sys, os, lzma, struct, time, datetime as dt, urllib.request, array
from concurrent.futures import ThreadPoolExecutor
base, d0, d1 = sys.argv[1], sys.argv[2], sys.argv[3]
MK = {'GOLD': ('XAUUSD', 1000), 'SILVER': ('XAGUSD', 1000), 'NASDAQ': ('USATECHIDXUSD', 1000), 'OIL': ('LIGHTCMDUSD', 1000), 'BTC': ('BTCUSD', 10)}
day0, day1 = dt.date.fromisoformat(d0), dt.date.fromisoformat(d1)
days = [day0 + dt.timedelta(n) for n in range((day1 - day0).days + 1)]
CACHE = os.path.join(base, 'data', 'duka', 'cache')
FAILED = []
def get(sym, scale, d):
    url = f'https://datafeed.dukascopy.com/datafeed/{sym}/{d.year}/{d.month - 1:02d}/{d.day:02d}/BID_candles_min_1.bi5'
    cf = os.path.join(CACHE, sym, f'{d.isoformat()}.bi5')
    raw = None
    if os.path.exists(cf):
        raw = open(cf, 'rb').read()
    else:
        for attempt in range(8):
            try:
                raw = urllib.request.urlopen(urllib.request.Request(url, headers={'user-agent': 'Mozilla/5.0'}), timeout=60).read()
                break
            except urllib.error.HTTPError as e:
                if e.code == 404: raw = b''; break
                time.sleep(3 + attempt * 5)
            except Exception:
                time.sleep(3 + attempt * 5)
        if raw is None:
            FAILED.append((sym, d.isoformat())); return []
        os.makedirs(os.path.dirname(cf), exist_ok=True)
        open(cf, 'wb').write(raw)
    if not raw: return []
    data = lzma.decompress(raw, format=lzma.FORMAT_ALONE)
    t0 = int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp() * 1000)
    out = []
    for i in range(len(data) // 24):
        s, o, c, l, h, v = struct.unpack('>5if', data[i * 24:(i + 1) * 24])
        if v <= 0 and o == c == l == h: continue
        out.append((t0 + s * 1000, o / scale, h / scale, l / scale, c / scale, v))
    return out
os.makedirs(os.path.join(base, 'data', 'duka'), exist_ok=True)
for mk, (sym, scale) in MK.items():
    t = time.time()
    with ThreadPoolExecutor(int(os.environ.get('THREADS', '3'))) as ex:
        parts = list(ex.map(lambda d: get(sym, scale, d), days))
    rows = [r for p in parts for r in p]
    a = array.array('d', [x for r in rows for x in r])
    with open(os.path.join(base, 'data', 'duka', f'{mk}_1m.f64'), 'wb') as f: a.tofile(f)
    print(mk, sym, len(rows), 'minutes', dt.datetime.utcfromtimestamp(rows[0][0] / 1000), '->', dt.datetime.utcfromtimestamp(rows[-1][0] / 1000), f'{time.time() - t:.0f}s', flush=True)
print('failed days (gaps):', len(FAILED), FAILED[:20], flush=True)
