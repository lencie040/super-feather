#!/usr/bin/env python3
"""重ね太鼓の .ktz（太鼓譜面）から Super Feather の譜面を自動生成するツール。

使い方:
  python3 tools/convert_ktz.py <ktzファイル> <曲ID> [--skip-course ura] [--audio audio2.mp3]

songs/<曲名>.feather（音源・譜面・曲情報をまとめたZIP）を書き出します。
太鼓のリズムを元にした「それっぽい」譜面なので、細かい調整は今後の譜面メーカーで行ってください。
"""
import argparse, json, os, shutil, sys, zipfile, math

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS = os.path.join(ROOT, 'songs')

# レーン: 0=左上(D) 1=左下(F) 2=右下(J) 3=右上(K) 4=左はばたき(G) 5=右はばたき(H)
UP = {'L': 0, 'R': 3}
LOW = {'L': 1, 'R': 2}
FLAP = {'L': 4, 'R': 5}
LEVEL_RANGE = {'easy': (1, 4), 'normal': (3, 7), 'hard': (5, 10), 'expert': (7, 12)}


def parse_osu(text):
    sec, gen, diff = None, {}, {}
    tps, objs = [], []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith('//'):
            continue
        if line.startswith('[') and line.endswith(']'):
            sec = line[1:-1]
            continue
        if sec in ('General', 'Difficulty', 'Metadata'):
            if ':' in line:
                k, v = line.split(':', 1)
                (diff if sec == 'Difficulty' else gen)[k.strip()] = v.strip()
        elif sec == 'TimingPoints':
            p = line.split(',')
            try:
                t, bl = float(p[0]), float(p[1])
            except ValueError:
                continue
            unin = p[6].strip() == '1' if len(p) > 6 else bl > 0
            tps.append({'t': t, 'bl': bl, 'meter': int(p[2]) if len(p) > 2 and p[2].strip().isdigit() else 4, 'unin': unin})
        elif sec == 'HitObjects':
            objs.append(line)
    tps.sort(key=lambda x: x['t'])
    reds = [x for x in tps if x['unin'] and x['bl'] > 0]
    sm = float(diff.get('SliderMultiplier', '1.4') or 1.4)

    def red_at(t):
        r = reds[0]
        for x in reds:
            if x['t'] <= t + 1:
                r = x
        return r

    def sv_at(t):
        sv = 1.0
        for x in tps:
            if x['t'] > t + 1:
                break
            sv = 1.0 if x['unin'] else (min(10, max(0.1, -100 / x['bl'])) if x['bl'] < 0 else 1.0)
        return sv

    hits, rolls = [], []
    for l in objs:
        p = l.split(',')
        if len(p) < 5:
            continue
        t, typ, hs = round(float(p[2])), int(p[3]), int(p[4])
        big, ka = bool(hs & 4), bool(hs & 10)
        if typ & 1:
            hits.append({'t': t, 'c': 'k' if ka else 'd', 'big': big})
        elif typ & 2:
            slides = int(p[6]) if len(p) > 6 else 1
            length = float(p[7]) if len(p) > 7 else 0
            dur = length / (sm * 100 * sv_at(t)) * red_at(t)['bl'] * slides
            rolls.append({'t': t, 'end': t + max(dur, 60), 'kind': 'roll'})
        elif typ & 8:
            end = int(p[5]) if len(p) > 5 else t + 500
            rolls.append({'t': t, 'end': max(end, t + 150), 'kind': 'balloon'})
    hits.sort(key=lambda h: h['t'])
    return {'reds': reds, 'hits': hits, 'rolls': rolls, 'red_at': red_at,
            'preview': int(gen.get('PreviewTime', '-1') or -1)}


def beat_pos(chart, t):
    r = chart['red_at'](t)
    return (t - r['t']) / r['bl'], r


def thin(chart, grid):
    """grid 拍刻みに乗るノーツだけを残し、間隔も grid 拍以上にする。"""
    if grid is None:
        return chart['hits'], chart['rolls']
    def keep(on_grid):
        out, last = [], -1e9
        for h in chart['hits']:
            b, r = beat_pos(chart, h['t'])
            q = b / grid
            if on_grid and abs(q - round(q)) > 0.08:
                continue
            if h['t'] - last < grid * r['bl'] * 0.9:
                if out and out[-1]['t'] == h['t']:
                    continue
                continue
            out.append(dict(h)); last = h['t']
        return out
    a, g = keep(True), keep(False)
    hits = a if len(a) >= len(g) * 0.55 else g
    rolls = [r for r in chart['rolls'] if r['end'] - r['t'] >= chart['red_at'](r['t'])['bl'] * grid]
    return hits, rolls


def build(chart, hits, rolls, diff, grid=None):
    hard_like = diff in ('hard', 'expert')
    # 同時押しのまとまり
    groups = []
    for h in hits:
        if groups and abs(groups[-1][0]['t'] - h['t']) <= 2:
            if diff != 'easy':
                groups[-1].append(h)
        else:
            groups.append([h])
    # 連打状の同色連続（drag化候補）
    drag_group = set()
    run_toggle = 0
    i = 0
    while i < len(groups):
        j = i
        while (j + 1 < len(groups) and len(groups[j + 1]) == 1 and len(groups[j]) == 1
               and not groups[j][0]['big'] and not groups[j + 1][0]['big']
               and groups[j + 1][0]['c'] == groups[i][0]['c']
               and groups[j + 1][0]['t'] - groups[j][0]['t'] <= beat_pos(chart, groups[j][0]['t'])[1]['bl'] * 0.26):
            j += 1
        if j - i + 1 >= 5 and hard_like:
            run_toggle += 1
            if run_toggle % 2 == 1:
                for k in range(i, j + 1):
                    drag_group.add(k)
        i = j + 1

    notes = []
    busy = [-1e9] * 6
    def place(t, typ, prefs, end=None):
        for lane in prefs:
            if busy[lane] < t - 1:
                n = {'t': int(t), 'type': typ, 'lane': lane}
                if end is not None:
                    n['end'] = int(end)
                    busy[lane] = end + 30
                notes.append(n)
                return lane
        return None

    def other(s):
        return 'R' if s == 'L' else 'L'

    # 連打・風船を先に配置
    roll_side = 'R'
    for r in sorted(rolls, key=lambda r: r['t']):
        roll_side = other(roll_side)
        bl = chart['red_at'](r['t'])['bl']
        if r['kind'] == 'balloon':
            place(r['t'], 'long', [UP[roll_side], UP[other(roll_side)], LOW[roll_side]], r['end'])
        else:
            step = bl * (0.25 if hard_like else 0.5)
            lane = LOW[roll_side]
            t = r['t']
            while t <= r['end'] + 1:
                notes.append({'t': int(round(t)), 'type': 'drag', 'lane': lane})
                t += step
            busy[lane] = r['end'] + 30

    side = 'L'; flap_side = 'R'; prev_t = -1e9; last_flap = -1e9; long_toggle = 0
    run_lane = None; drag_side = 'R'
    for gi, g in enumerate(groups):
        t = g[0]['t']
        b, red = beat_pos(chart, t)
        bl = red['bl']; bar = bl * red['meter']
        nxt = groups[gi + 1][0]['t'] if gi + 1 < len(groups) else None
        is_last = gi == len(groups) - 1
        on_beat = abs(b - round(b)) < 0.04
        need_flap = on_beat and t - last_flap >= bar * 2 - 2
        if gi in drag_group:
            if run_lane is None or gi - 1 not in drag_group:
                drag_side = other(drag_side)
                run_lane = (LOW if g[0]['c'] == 'd' else UP)[drag_side]
            notes.append({'t': t, 'type': 'drag', 'lane': run_lane})
            prev_t = t
            continue
        if any(h['big'] for h in g) or is_last or (need_flap and len(g) == 1):
            flap_side = other(flap_side)
            if is_last and len(g) > 1:
                place(t, 'flap', [4]); place(t, 'flap', [5])
            else:
                place(t, 'flap', [FLAP[flap_side], FLAP[other(flap_side)]])
            last_flap = t; prev_t = t
            continue
        if len(g) == 1:
            h = g[0]
            side = other(side)
            table = LOW if h['c'] == 'd' else UP
            alt = UP if h['c'] == 'd' else LOW
            prefs = [table[side], table[other(side)], alt[side], alt[other(side)]]
            gap = (nxt - t) if nxt is not None else 0
            if nxt is not None and gap >= bl * max(2, (grid or 0) * 2) - 2:
                long_toggle += 1
                if long_toggle % 2 == 1:
                    length = min(gap - bl, bl * 4)
                    length = round(length / (bl / 2)) * (bl / 2)
                    if length >= bl * 0.9:
                        place(t, 'long', prefs, t + length)
                        prev_t = t
                        continue
            place(t, 'tap', prefs)
        else:
            ds = [h for h in g if h['c'] == 'd']; ks = [h for h in g if h['c'] == 'k']
            if ds and ks:
                place(t, 'tap', [LOW['L'], LOW['R']]); place(t, 'tap', [UP['R'], UP['L']])
            else:
                table = LOW if ds else UP
                place(t, 'tap', [table['L']]); place(t, 'tap', [table['R']])
        prev_t = t
    notes.sort(key=lambda n: (n['t'], n['lane']))
    # 同じレーン・同じ時刻の重複を除去
    out, seen = [], set()
    for n in notes:
        k = (n['t'], n['lane'])
        if k in seen:
            continue
        seen.add(k); out.append(n)
    return out


def estimate(notes, diff):
    if not notes:
        return 1
    w = {'tap': 1.0, 'flap': 1.15, 'long': 1.3, 'drag': 0.35}
    ts = [n['t'] for n in notes]
    dur = max(1.0, (max(ts) - min(ts)) / 1000)
    avg = sum(w[n['type']] for n in notes) / dur
    peak, j = 0, 0
    for i in range(len(notes)):
        while notes[i]['t'] - notes[j]['t'] > 2000:
            j += 1
        peak = max(peak, sum(w[n['type']] for n in notes[j:i + 1]) / 2)
    metric = avg * 0.55 + peak * 0.45
    lv = 0.8 + metric * 1.25
    lo, hi = LEVEL_RANGE[diff]
    return int(max(lo, min(hi, round(lv)))), round(metric, 2)


def safe_name(title):
    import re
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', title).strip() or 'song'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ktz'); ap.add_argument('song_id')
    ap.add_argument('--skip-course', action='append', default=[])
    ap.add_argument('--audio')
    a = ap.parse_args()
    z = zipfile.ZipFile(a.ktz)
    meta = json.loads(z.read('kasane.json'))
    song = meta['song']
    charts, audio_name = {}, None
    for c in meta['charts']:
        if c['course'] in a.skip_course or c['course'] in charts:
            continue
        text = z.read(c['path']).decode('utf-8-sig', 'replace')
        ch = parse_osu(text)
        for line in text.splitlines():
            if line.startswith('AudioFilename'):
                ch['audio'] = line.split(':', 1)[1].strip()
        charts[c['course']] = ch
    # 候補（元譜面 × 間引き幅）を作り、ノーツ数が Easy < Normal < Hard < Expert になるよう選ぶ
    cands = []
    for course, ch in charts.items():
        seen = set()
        for grid in (None, 0.5, 1.0, 2.0):
            hits, rolls = thin(ch, grid)
            n = len(hits) + 2 * len(rolls)
            if n in seen or n < 6:
                continue
            seen.add(n)
            cands.append({'course': course, 'grid': grid, 'n': n})
    rank = {'ura': 5, 'oni': 4, 'hard': 3, 'normal': 2, 'easy': 1}
    authored = [c for c in cands if c['grid'] is None]
    top = max(authored, key=lambda c: (rank.get(c['course'], 0), c['n']))
    plan = {'expert': (top['course'], None)}
    N, prev = top['n'], top['n']
    for diff, ratio in (('hard', 0.62), ('normal', 0.4), ('easy', 0.24)):
        pool = [c for c in cands if c['n'] <= prev * 0.9] or [min(cands, key=lambda c: c['n'])]
        best = min(pool, key=lambda c: abs(math.log(c['n'] / (N * ratio))) - (0.15 if c['grid'] is None else 0))
        plan[diff] = (best['course'], best['grid'])
        prev = best['n']
    src_audio = a.audio or charts[plan['expert'][0]]['audio']
    ext = os.path.splitext(src_audio)[1].lower()
    first_chart = charts[plan['expert'][0]]
    bpm = round(60000 / first_chart['reds'][0]['bl'], 1)
    timing = [{'t': round(r['t'], 2), 'bpm': round(60000 / r['bl'], 3), 'meter': r['meter']} for r in first_chart['reds']]
    meta = {'format': 'super-feather', 'version': 1, 'id': a.song_id, 'title': song['title'],
            'artist': song.get('artist', ''), 'audio': 'audio' + ext, 'cover': None, 'bpm': bpm,
            'timing': timing, 'charts': {}}
    chart_files = {}
    last_t = 0
    prev_lv = 0
    for diff in ('easy', 'normal', 'hard', 'expert'):
        src, grid = plan[diff]
        ch = charts[src]
        hits, rolls = thin(ch, grid)
        notes = build(ch, hits, rolls, diff, grid)
        lv, metric = estimate(notes, diff)
        lv = min(12, max(lv, prev_lv + 1)); prev_lv = lv
        last_t = max(last_t, notes[-1]['t'] if notes else 0)
        designer = 'auto (重ね太鼓 ' + src + ' から変換)'
        chart_files[diff] = {'format': 'super-feather-chart', 'version': 1, 'difficulty': diff,
                             'level': lv, 'designer': designer, 'offset': 0, 'notes': notes}
        meta['charts'][diff] = {'file': f'charts/{diff}.json', 'level': lv, 'notes': len(notes), 'designer': designer}
        counts = {k: sum(1 for n in notes if n['type'] == k) for k in ('tap', 'drag', 'long', 'flap')}
        print(f'  {diff:7s} src={src:6s} grid={grid} lv={lv:2d} metric={metric} {counts}')
    prev = ch['preview']
    meta['preview'] = prev if prev and prev > 0 else int(last_t * 0.35)
    os.makedirs(SONGS, exist_ok=True)
    out = os.path.join(SONGS, safe_name(song['title']) + '.feather')
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zo:
        zo.writestr('song.json', json.dumps(meta, ensure_ascii=False, indent=1))
        zo.writestr(meta['audio'], z.read(src_audio), compress_type=zipfile.ZIP_STORED)
        for diff, data in chart_files.items():
            zo.writestr(f'charts/{diff}.json', json.dumps(data, ensure_ascii=False, separators=(',', ':')))
    print('->', os.path.relpath(out, ROOT))
    print('ok', a.song_id, song['title'])


if __name__ == '__main__':
    main()
