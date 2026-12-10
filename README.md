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

## 曲の追加（.feather ファイル）

曲は **`.feather` ファイル1つ** で完結します（音源・譜面・ジャケットをまとめたもの）。

1. [譜面メーカー](https://lencie040.github.io/super-feather/editor.html) で譜面を作り、「.feather を書き出す」で保存する
2. そのファイルを `songs/` に置いてコミット・プッシュする（サブフォルダに分けてもOK）

これだけで曲選択に並びます。GitHub Actions（`.github/workflows/pages.yml`）が公開のたびに
`tools/build_manifest.py` で `songs/` の `.feather` を調べ、曲一覧 `songs/manifest.json` を自動で作ります。
曲の削除はファイルを消すだけです。

公開しないで遊びたいときは、曲選択画面の「.feather を読み込む」で選ぶと「マイ譜面」としてそのブラウザに保存されます。

### 譜面メーカーでできること

- 音源から新規作成 / .feather を開く / 公開中の曲を開いて編集
- タップ・ロング・ドラッグ・はばたきの配置（D F G H J K の6段。G/H ははばたき専用）、選択・移動・範囲選択・削除・左右反転
- コピー / 切り取り / 貼り付け（難易度をまたいでOK）、元に戻す / やり直し、他の難易度から丸ごとコピー
- スナップ（4〜64分）、ズーム、波形表示、再生速度（音程そのまま）、メトロノーム、ノーツ音
- 再生しながらキーで置くリアルタイム入力
- BPM・拍子の変化（タイミング点）、タップでBPM計測、試聴位置、ジャケット画像、曲名・作曲者・譜面作者
- レベルの自動推定（手動指定も可）、ノーツ数・密度・最大きょりの統計、置き方の注意表示
- 最初から / カーソル位置からのテストプレイ（終わると譜面メーカーに戻ります）
- ブラウザへの自動下書き保存

### .feather の中身

ZIP 形式で、次のファイルが入っています。

```
song.json          曲の情報
audio.mp3          音源（.ogg / .wav / .m4a も可）
cover.png          ジャケット（なくてもOK）
charts/easy.json   各難易度の譜面（ない難易度は省略）
charts/normal.json
charts/hard.json
charts/expert.json
```

`song.json`:

```json
{
  "format": "super-feather", "version": 1,
  "id": "suiheisen-kaze", "title": "水平線と風の色", "artist": "Yume_AK",
  "audio": "audio.mp3", "cover": null,
  "bpm": 140, "timing": [{ "t": 1280, "bpm": 140, "meter": 4 }], "preview": 6072,
  "charts": { "normal": { "file": "charts/normal.json", "level": 5, "notes": 49, "designer": "" } }
}
```

`charts/<難易度>.json`:

```json
{
  "format": "super-feather-chart", "version": 1, "difficulty": "normal",
  "level": 5, "designer": "", "offset": 0,
  "notes": [
    { "t": 1000, "type": "tap",  "lane": 0 },
    { "t": 1500, "type": "long", "lane": 3, "end": 2500 },
    { "t": 2000, "type": "drag", "lane": 1 },
    { "t": 3000, "type": "flap", "lane": 4 }
  ]
}
```

- `id` は記録の保存に使われます。同じ曲を作り直すときは変えないでください。
- `t` / `end` は曲の先頭からのミリ秒。`offset` は全ノーツに足すミリ秒。
- `lane`: 0=左上(D) 1=左下(F) 2=右下(J) 3=右上(K) 4=左はばたき(G) 5=右はばたき(H)
- `type`: `tap` / `long`（`end` 必須）/ `drag` は lane 0〜3、`flap` は lane 4〜5。

## 収録曲について

[重ね太鼓](https://lencie040.github.io/kasane_taiko/) の曲を移植しています。譜面は `tools/convert_ktz.py` で太鼓譜面から自動変換したものです（譜面メーカーで開いて手直しできます）。

```
python3 tools/convert_ktz.py <曲.ktz> <曲ID>
```

## ローカルで動かす

```
python3 -m http.server 8000
```

http://localhost:8000 を開きます。`songs/manifest.json` がないときはフォルダ一覧から `.feather` を探すので、
`songs/` にファイルを置くだけで確認できます。3D描画には [three.js](https://threejs.org/)、.feather の読み書きには [JSZip](https://stuk.github.io/jszip/)（どちらもCDN）を使っています。
