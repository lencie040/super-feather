#!/usr/bin/env python3
"""songs/ 以下の .feather を探して songs/manifest.json（曲一覧）を作る。

GitHub Pages への公開時に GitHub Actions が自動で実行します。
手元で python3 -m http.server を使う場合は、このファイルがなくてもゲームがフォルダ一覧から曲を探します。
"""
import json, os, sys, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS = os.path.join(ROOT, 'songs')
DIFFS = ('easy', 'normal', 'hard', 'expert')


def main():
    songs, seen, errors = [], {}, 0
    for base, dirs, files in os.walk(SONGS):
        dirs.sort()
        for name in sorted(files):
            if not name.lower().endswith('.feather'):
                continue
            full = os.path.join(base, name)
            rel = os.path.relpath(full, ROOT).replace(os.sep, '/')
            try:
                with zipfile.ZipFile(full) as z:
                    names = {n.lower(): n for n in z.namelist()}
                    meta = json.loads(z.read(names['song.json']).decode('utf-8'))
                if meta.get('format') != 'super-feather':
                    raise ValueError('format が super-feather ではありません')
                if meta.get('id') in seen:
                    raise ValueError(f"曲ID {meta['id']} が {seen[meta['id']]} と重複しています")
                seen[meta['id']] = rel
                charts = {d: {'level': c.get('level'), 'notes': c.get('notes'), 'designer': c.get('designer', '')}
                          for d, c in (meta.get('charts') or {}).items() if d in DIFFS}
                songs.append({'path': rel, 'id': meta['id'], 'title': meta.get('title', name), 'artist': meta.get('artist', ''),
                              'bpm': meta.get('bpm'), 'preview': meta.get('preview', 0), 'charts': charts,
                              'size': os.path.getsize(full)})
            except Exception as e:  # 壊れたファイルは飛ばして続ける
                errors += 1
                print(f'::warning file={rel}::読み込めませんでした: {e}', file=sys.stderr)
    out = os.path.join(SONGS, 'manifest.json')
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'version': 1, 'songs': songs}, f, ensure_ascii=False, indent=1)
    print(f'{len(songs)} 曲を songs/manifest.json に書き出しました（読み込めないファイル {errors} 件）')


if __name__ == '__main__':
    main()
