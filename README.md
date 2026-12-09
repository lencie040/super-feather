# スーパーフェザー (Super Feather)

羽ばたいて進む、ふわふわ3Dリズムゲーム。PCブラウザ（キーボード）専用です。

## あそびかた

| キー | 場所 |
| --- | --- |
| D / K | 左の羽・上 / 右の羽・上 |
| F / J | 左の羽・下 / 右の羽・下 |
| G / H | 左ではばたく / 右ではばたく（水色ノーツ） |
| Esc / Space | ポーズ |

| ノーツ | 色 | 来る向き | 操作 |
| --- | --- | --- | --- |
| タップ | 薄青 | 上から | タイミングよく押す |
| ロング | 薄ピンク | 上から | 押して終点まで離さない（途中で離す・途中から押すと MISS） |
| ドラッグ | 薄橙 | 下から | 押しっぱなしでOK（押していれば PERFECT+） |
| はばたき | 薄水色 | 真上から | 叩くとチャージを解放して前へ進む |

- 判定: PERFECT+ ±25ms / PERFECT ±40ms / GREAT ±80ms / GOOD ±100ms / それ以外は MISS
- コンボは GREAT 以上でつながります。
- チャージ: PERFECT+ 10 / PERFECT 8 / GREAT 5 / GOOD 2 / MISS 0。
  はばたきノーツを叩くと、たまったチャージ分だけ進みます（GREAT 85%、GOOD 60%。はばたきを MISS するとチャージが半分に減ります）。
- 全ノーツ PERFECT+ で進めるきょりを100%として、曲の終わりまでに **60%** 進めばクリア。
- 難易度は EASY / NORMAL / HARD / EXPERT。レベルは 1〜20 の枠で、現在は 12 までを使っています。

## 譜面フォーマット

`songs/<曲ID>/<難易度>.json`:

```json
{
  "format": "super-feather-chart",
  "version": 1,
  "song": "suiheisen-kaze",
  "difficulty": "normal",
  "level": 5,
  "offset": 0,
  "timing": [{ "t": 410, "bpm": 140, "meter": 4 }],
  "notes": [
    { "t": 1000, "type": "tap",  "lane": 0 },
    { "t": 1500, "type": "long", "lane": 3, "end": 2500 },
    { "t": 2000, "type": "drag", "lane": 1 },
    { "t": 3000, "type": "flap", "lane": 4 }
  ]
}
```

- `t` / `end` は曲の先頭からのミリ秒。`offset` は全ノーツに足すミリ秒。
- `lane`: 0=左上(D) 1=左下(F) 2=右下(J) 3=右上(K) 4=左はばたき(G) 5=右はばたき(H)
- `type`: `tap` / `long`（`end` 必須）/ `drag` は lane 0〜3、`flap` は lane 4〜5。
- `songs/index.json` に曲の一覧（タイトル・作曲者・音源・BPM・試聴位置・各難易度のファイルとレベル）があります。

曲選択画面の「譜面ファイルを読み込む」から、この形式の .json（と必要なら音源）を選ぶと、公開せずにその場で遊べます。
`song` に収録曲のIDを書けば、その曲の音源が使われます。

## 収録曲について

[重ね太鼓](https://lencie040.github.io/kasane_taiko/) の曲を移植しています。譜面は `tools/convert_ktz.py` で太鼓譜面から自動変換したもので、今後譜面メーカーで作り直す予定です。

```
python3 tools/convert_ktz.py <曲.ktz> <曲ID>
```

## ローカルで動かす

```
python3 -m http.server 8000
```

http://localhost:8000 を開きます。3D描画には [three.js](https://threejs.org/)（CDN）を使っています。
