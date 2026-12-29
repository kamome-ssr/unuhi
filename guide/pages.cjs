// The words, the cut-outs and the red boxes of the guide. Change the text here, then npm run guide.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
module.exports = ({ rects, version, base, prompt }) => {
  const logo = readFileSync(join(__dirname, '../assets/logo.svg'), 'utf8').replace(/<\?xml.*?\?>/, ''),
    mark = 'assets/mark.svg'
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const used = {},
    first = {}
  let n = 1
  // Areas are [x, y, width, height] in the app's own pixels.
  const full = [0, 0, 1240, 800]
  const r = (name, key) => {
    const a = rects[name]?.[key]
    if (!a)
      throw Error(
        `guide/shots に「${name}」の ${key} がありません。npm run guide shoot で撮り直してください。`,
      )
    return a
  }
  const grow = ([x, y, w, h], a, b) => [x - a, y - b, w + 2 * a, h + 2 * b]
  const trim = ([x, y, w, h], d) => [x, y, w, h - d]
  const above = ([x, y, w, h], d) => [x, y - d, w, h + d]
  const top = ([x, y, w], h) => [x - 8, y - 10, w + 16, h]
  // crop: the part of the picture to show. boxes: [number, area, where the number goes]
  const shot = (name, crop, boxes, W = 770, H = 500) => {
    const [x, y, w, h] = crop,
      k = Math.min(W / w, H / h)
    ;(used[name] ??= []).push(n + 1)
    const marks = boxes.map(([i, b, c = 'tl']) => {
      if (b[0] < x || b[1] < y || b[0] + b[2] > x + w || b[1] + b[3] > y + h)
        throw Error(
          `${n + 1}ページの赤い枠 ${i} が、画面写真「${name}」の切り抜きの外にあります。guide/pages.cjs を直してください。`,
        )
      const p = 5
      return `<div class="box ${c}" style="left:${(b[0] - x) * k - p}px;top:${(b[1] - y) * k - p}px;width:${b[2] * k + 2 * p}px;height:${b[3] * k + 2 * p}px"><b>${i}</b></div>`
    })
    return `<div class="shot" style="width:${w * k}px;height:${h * k}px"><div class="clip"><img src="guide/shots/${name}.jpg" style="width:${1240 * k}px;left:${-x * k}px;top:${-y * k}px"></div>${marks.join('')}</div>`
  }
  const stack = (...a) => `<div class="stack">${a.join('')}</div>`
  const steps = (l) =>
    `<ol>${l.map(([t, d]) => `<li><h3>${t}</h3>${d ? `<p>${d}</p>` : ''}</li>`).join('')}</ol>`
  const S = ['はじめる準備', '動画を追加する', '字幕を作って仕上げる', '外部のAIで翻訳']
  const page = (s, title, left, right, note = '') => {
    first[s] ??= n + 1
    return `<section><header><span class="tag">${s === 4 ? 'TIPS' : s}　${S[s - 1]}</span><h2>${title}</h2></header><div class="body"><div class="left">${left}</div><div class="right">${right}${note ? `<div class="note">${note}</div>` : ''}</div></div><footer><span>Unuhi かんたんガイド</span><span>${++n}</span></footer></section>`
  }
  // Drawn, because the page of a new version does not exist yet when its guide is made.
  const assets = `<div class="draw assets"><h4>▾ Assets</h4><ul><li>はじめに（使い方）</li><li>かんたんガイド（PDF）</li><li>releases.json</li><li class="on">Unuhi-${version}-mac-arm64.zip<b class="num">1</b></li><li>Source code (zip)</li></ul><small>図はイメージです。項目や並び順は少し違うことがあります。</small></div>`
  const pages = [
    page(
      1,
      'アプリをダウンロードする',
      assets,
      steps([
        ['「Unuhi-…-mac-arm64.zip」を押す', '配布ページの下のほう、「Assets」の一覧にあります。'],
        [
          'zipをダブルクリックして展開する',
          '「ダウンロード」フォルダにあります。Safariでは自動で展開されることがあります。',
        ],
      ]),
      '配布ページ<br><a href="https://github.com/kamome-ssr/unuhi/releases/latest">github.com/kamome-ssr/unuhi/releases/latest</a><br>「Source code」や「releases.json」は不要です。',
    ),
    page(
      1,
      '「アプリケーション」に移して開く',
      `<div class="draw"><div class="move"><div class="ic"><img src="${mark}"><span>Unuhi</span></div><div class="arrow"><b class="num">1</b><svg width="130" height="30"><path d="M4 15H118M104 4l16 11-16 11" fill="none" stroke="#e5322d" stroke-width="4"/></svg></div><div class="ic"><div class="folder">A</div><span>アプリケーション</span></div></div><div class="alert"><img src="${mark}"><h4>“Unuhi”はインターネットからダウンロードされたアプリです。開いてもよろしいですか？</h4><p>Appleによるチェックで悪質なソフトウェアは検出されませんでした。</p><div class="btns"><i>キャンセル</i><i class="go">開く<b class="num">2</b></i></div></div><small>図はイメージです。実際の画面や文言はmacOSの版によって少し違います。</small></div>`,
      steps([
        ['Unuhiを「アプリケーション」へ移す', '移さないと、自動の更新が使えません。'],
        ['Unuhiを開き、確認が出たら「開く」を押す', 'この確認は最初の1回だけです。'],
      ]),
      '「マルウェアが含まれていないことを検証できませんでした」と出たら開かずに、配布ページから最新版をダウンロードし直してください。',
    ),
    page(
      1,
      'モデルを用意する',
      stack(
        shot('home', [760, 0, 480, 60], [[1, r('home', 'gear'), 'tr']], 560, 90),
        shot(
          'models',
          grow(r('models', 'box'), 8, 10),
          [
            [2, r('models', 'turbo'), 'l'],
            [3, r('models', 'qwen'), 'l'],
          ],
          560,
          440,
        ),
      ),
      steps([
        ['右上の歯車を押す', '「モデル管理」が開きます。'],
        ['文字起こしの「高精度モデル」をダウンロード', '約574 MB。「標準モデル」は不要です。'],
        ['「翻訳」をダウンロード', '約1.3 GB。'],
      ]),
      'この準備は省略できます。初めて字幕を作るときに、必要なモデルが自動でダウンロードされます。',
    ),
    page(
      2,
      '動画を1本追加する',
      shot('home', full, [
        [1, r('home', 'drop')],
        [2, r('home', 'demo'), 'tr'],
      ]),
      steps([
        [
          '動画をここにドラッグ＆ドロップ',
          '「動画を選択」を押して選ぶこともできます。1本だけなら、そのまま編集画面が開きます。',
        ],
        ['まず試すならサンプルを開く', 'モデルがなくても、編集と書き出しを試せます。'],
      ]),
      '対応形式: MP4・MOV・M4V・WebM・MKV<br>動画はMacの中だけで処理し、インターネットには送りません。',
    ),
    page(
      2,
      'たくさんの動画をまとめて追加する',
      shot('library', full, [
        [1, r('library', 'add'), 'tr'],
        [2, r('library', 'rows')],
        [3, r('library', 'make')],
      ]),
      steps([
        ['「動画を追加」で動画やフォルダを選ぶ', '複数の動画やフォルダのドロップでも追加できます。'],
        [
          '一覧を確認する',
          '一部だけ処理するときは、左のチェックを入れます。名前を押すと編集画面が開きます。',
        ],
        ['「○本の字幕を作成」を押す', '次の画面で「高精度」を選んで始めます。上から順に1本ずつ作成します。'],
      ]),
      '元の動画は移動もコピーもしません。追加した後は、動画の場所や名前を変えないでください。',
    ),
    page(
      3,
      '字幕を自動で作る',
      shot('create', full, [
        [1, trim(r('create', 'asr'), 12), 'l'],
        [2, r('create', 'start'), 'l'],
      ]),
      steps([
        [
          '文字起こしで「高精度」を選ぶ',
          '最初は「標準」になっています。一度選ぶと、次の動画からは「高精度」になります。',
        ],
        ['「字幕を自動作成」を押す', '英語の音声を文字にし、日本語に翻訳します。'],
      ]),
      '英語の音声が入った動画が対象です。モデルを用意していないときは、先に約1.85 GBのダウンロードが始まります。',
    ),
    page(
      3,
      '作成が終わるのを待つ',
      shot(
        'progress',
        grow(r('progress', 'box'), 48, 47),
        [
          [1, above(r('progress', 'bar'), 34), 'l'],
          [2, r('progress', 'stop'), 'l'],
        ],
        770,
        480,
      ),
      steps([
        ['進み具合を確認する', '「文字起こし」、「翻訳」の順に進みます。'],
        [
          '途中でやめるときは「中止」',
          'ここまでの結果は残ります。同じ動画を開き、「続きから再開」で続けられます。',
        ],
      ]),
      '長い動画は時間がかかります。Macを電源につなぎ、画面を閉じずにお待ちください。',
    ),
    page(
      3,
      'できた字幕を確認する',
      shot('list', full, [
        [1, r('list', 'list')],
        [2, r('list', 'player')],
        [3, r('list', 'check'), 'tr'],
      ]),
      steps([
        ['字幕の一覧を見る', '上から、表示時間・英語・日本語です。押すと、その場面に移動します。'],
        ['動画と見比べる', '再生しながら、字幕の内容とタイミングを確かめます。'],
        ['「要確認」で絞り込む', '空欄や長すぎる字幕などを見つけられます。'],
      ]),
      '<b>自動の文字起こしと翻訳には誤りが含まれます。</b>名前・数字・否定の表現は、特に英語と見比べてください。',
    ),
    page(
      3,
      '字幕を直す',
      shot(
        'list',
        [0, 60, 760, 740],
        [
          [1, r('list', 'ja'), 'tr'],
          [2, r('list', 're'), 'l'],
          [3, grow(r('list', 'cap'), 12, 8), 'l'],
        ],
        770,
        520,
      ),
      steps([
        ['日本語を直す', '文を書き換えるだけです。自動で保存されます。'],
        ['英語を直したら「再翻訳」を押す', '聞き取りの誤りを直してから、その字幕だけを翻訳し直します。'],
        ['字幕をドラッグして位置を変える', '顔や文字と重なるときに動かします。'],
      ]),
      '間違えたら <b>⌘Z</b> で取り消せます。<b>Space</b> で再生・停止します。',
    ),
    page(
      3,
      '文字の見た目を変える',
      shot('style', full, [
        [1, r('style', 'tab'), 'tr'],
        [2, r('style', 'place'), 'l'],
        [3, r('style', 'look'), 'l'],
      ]),
      steps([
        ['「スタイル」を開く', ''],
        ['位置を選ぶ', '「この字幕」だけか、「全体」かを選んでから、上・中央・下を押します。'],
        ['文字の色とサイズを選ぶ', 'すべての字幕に反映されます。'],
      ]),
      '左の動画で、仕上がりを確認しながら調整できます。',
    ),
    page(
      3,
      '書き出す',
      stack(
        shot('list', [760, 0, 480, 60], [[1, r('list', 'exp'), 'l']], 560, 90),
        shot(
          'export',
          grow(r('export', 'box'), 8, 10),
          [
            [2, r('export', 'options'), 'tr'],
            [3, r('export', 'go'), 'l'],
          ],
          560,
          440,
        ),
      ),
      steps([
        ['右上の「書き出す」を押す', ''],
        [
          '形式を選ぶ',
          '<b>字幕付きMP4</b>: 字幕を焼き込んだ動画<br><b>SRT</b>: 動画サイトや編集ソフト用の字幕',
        ],
        ['「保存先を選択」を押す', '選んだ場所に新しいフォルダができ、その中に保存されます。'],
      ]),
      '元の動画は変わりません。日本語が空欄の字幕があると書き出せないので、入力するか削除してください。',
    ),
    page(
      4,
      '文章をコピーして頼む（かんたん）',
      stack(
        shot('hear', [766, r('hear', 'asr')[1] - 11, 454, 253], [[1, r('hear', 'hear'), 'l']], 600, 215),
        shot(
          'outside',
          top(r('outside', 'box'), 400),
          [
            [2, r('outside', 'copy'), 'l'],
            [3, r('outside', 'paste'), 'l'],
          ],
          600,
          320,
        ),
      ),
      steps([
        ['「文字起こしだけ行う」を押す', '「高精度」を選んでから押すと、英語の字幕だけができます。'],
        [
          '「コピー」してAIに貼り付ける',
          '右下の「空欄を翻訳」→「外部のAIで…」で開きます。頼み方の文章も一緒に入ります。',
        ],
        ['AIの返答をコピーし、取り込む', '「コピーした返答を取り込む」を押すと、空欄に日本語が入ります。'],
      ]),
      'ClaudeやChatGPTなど、ふだん使っているAIで使えます。この方法なら「翻訳」モデルは不要です。150件を超える字幕は、自動で分けてコピーします。',
    ),
    page(
      4,
      'SRTファイルとは',
      `<div class="srt"><div class="file">月の観察.en.srt</div><div class="cue"><i class="m"><b class="num">1</b>3</i><br><i class="m"><b class="num">2</b>00:00:02,120 --&gt; 00:00:04,755</i><br><i class="m"><b class="num">3</b>The moon does not make its own light.</i></div><div class="cue">4<br>00:00:04,895 --&gt; 00:00:07,370<br>It reflects light from the sun.</div></div>`,
      steps([
        ['番号', '字幕の順番です。'],
        [
          '表示する時間',
          '「始まり --&gt; 終わり」です。最後の3桁は1000分の1秒です。<b>翻訳しても変えません。</b>',
        ],
        ['字幕の文', '翻訳するのはここだけです。字幕と字幕の間は1行空けます。'],
      ]),
      'SRTは、字幕の文と時間だけを書いたテキストファイルです。Unuhiでは、英語は <b>.en.srt</b>、日本語は <b>.ja.srt</b> の名前で書き出します。',
    ),
    page(
      4,
      'SRTファイルを渡して頼む',
      stack(
        shot(
          'exporten',
          [r('exporten', 'box')[0] - 8, r('exporten', 'en')[1] - 18, 481, 225],
          [[1, r('exporten', 'en'), 'tr']],
          600,
          250,
        ),
        shot('filemenu', top(r('filemenu', 'box'), 235), [[3, r('filemenu', 'ja'), 'tr']], 600, 280),
      ),
      steps([
        [
          '「英語の原文（SRT）」だけを書き出す',
          '「書き出す」を押し、ほかの形式のチェックを外して保存します。',
        ],
        [
          'AIにファイルを添付し、翻訳を頼む',
          '次のページのプロンプト例を貼り付けて送り、日本語のSRTファイルを受け取ります。',
        ],
        [
          '日本語のSRTを読み込む',
          '「ファイル」→「日本語のSRTを読み込む」で選びます。時間が同じ字幕に日本語が入ります。',
        ],
      ]),
      '「時刻が合わない」と出たら「合う○件だけ取り込む」を選びます。足りない分は、空欄のまま残ります。',
    ),
    page(
      4,
      'プロンプト例（SRTファイル用）',
      `<pre class="prompt">${escape(prompt)}</pre>`,
      steps([
        [
          'そのまま貼り付けて使う',
          '<a href="https://github.com/kamome-ssr/unuhi/blob/main/docs/translate-prompt.md">コピー用のページを開く</a>',
        ],
        ['【用語】を書き換える', '人名・商品名・専門用語の訳し方を書きます。なければ消します。'],
        ['口調や長さを変える', '例: 「です・ます」を「だ・である」に変える。'],
      ]),
      '<b>途中で止まったら</b>「続きの番号から、同じ形式で」と頼みます。<br><b>文章で返ってきたら</b>、字幕の部分だけを標準テキスト（UTF-8）で保存し、名前の最後を .srt にします。<br><b>字幕の文はAIのサービスに送られます。</b>公開前の内容は、利用条件を確かめてから渡してください。',
    ),
    `<section><header><span class="tag">参考</span><h2>困ったとき</h2></header><div class="faq">${[
      [
        'アプリが開けない',
        'Intel Macでは動きません。Apple Silicon（M1以降）とmacOS 13.3以降かを確認し、配布ページから最新版をダウンロードし直してください。',
      ],
      [
        'モデルをダウンロードできない',
        'ネット接続と、Macの空き容量を確認してください。途中で切れても、続きから再開できます。',
      ],
      [
        '動画が再生できない',
        '「プレビューを作成」を押すと、確認用の動画を作って再生できます。書き出しには元の動画を使います。',
      ],
      [
        '前に作った字幕を開きたい',
        '左上のUnuhiのロゴを押すと、一覧に戻れます。動画の名前を押すと続きから編集できます。',
      ],
      [
        '元の動画が見つからないと出る',
        '動画の場所や名前を変えると開けません。元に戻してからお試しください。',
      ],
      [
        '新しい版にしたい',
        `右上のバージョン（v${version}など）を押し、案内が出たら「再起動して更新」を押します。字幕とモデルは残ります。`,
      ],
    ]
      .map(([a, b]) => `<div><h3>${a}</h3><p>${b}</p></div>`)
      .join(
        '',
      )}</div><footer><span>サンプル映像: NASA's Scientific Visualization Studio</span><span>${++n}</span></footer></section>`,
  ]
  const cover = `<section class="cover"><div><div class="logo">${logo}</div><h1>かんたんガイド</h1><p>英語の動画に、日本語字幕を付けるまで</p></div><div class="toc">${[
    ['はじめる準備', 'ダウンロード・起動・モデルの用意', first[1]],
    ['動画を追加する', '1本ずつ・まとめて追加', first[2]],
    ['字幕を作って仕上げる', '自動作成・確認・修正・書き出し', first[3]],
    ['TIPS: 外部のAIで翻訳', 'ClaudeやChatGPTに頼む・プロンプト例', first[4]],
  ]
    .map(
      ([a, b, c], i) =>
        `<div><b>${i < 3 ? i + 1 : '＋'}</b><span><h3>${a}</h3><p>${b}</p></span><em>${c}ページ</em></div>`,
    )
    .join('')}<p class="req">必要なもの: Apple Silicon（M1以降）のMac、macOS 13.3以降</p></div></section>`
  const css = `.srt{width:640px;background:#fff;border-radius:10px;box-shadow:0 0 0 1px #cfd8de;font:21px/2.1 Menlo,monospace}.srt .file{background:#e2f4f4;color:#014262;font:600 16px/1 "Hiragino Sans";padding:15px 24px;border-radius:10px 10px 0 0}.cue{padding:20px 24px 14px 64px;color:#6b7a84}.cue .m{font-style:normal;color:#17242e;position:relative;outline:4px solid #e5322d;outline-offset:3px;border-radius:4px;padding:0 6px;display:inline-block;line-height:1.5;margin:7px 0}.cue .num{left:-48px;top:1px}.prompt{width:720px;background:#f7fafa;border:4px solid #e5322d;border-radius:10px;padding:20px 26px;font:15.5px/1.6 "Hiragino Sans";white-space:pre-wrap}@page{size:1280px 720px;margin:0}*{box-sizing:border-box;margin:0;padding:0}body{font-family:"Hiragino Sans",sans-serif;color:#17242e;-webkit-print-color-adjust:exact;line-break:strict}
section{width:1280px;height:720px;page-break-after:always;position:relative;overflow:hidden;background:#fff;padding:38px 52px}section:last-child{page-break-after:auto}
header{display:flex;align-items:center;gap:20px;height:48px}.tag{background:#e2f4f4;color:#014262;font-size:15px;font-weight:600;padding:8px 14px;border-radius:6px;white-space:nowrap}h2{font-size:31px;color:#014262;font-weight:700}
.body{display:flex;gap:36px;height:540px;margin-top:22px;align-items:center}.left{width:770px;flex:none;display:flex;justify-content:center}.right{flex:1}
.shot{position:relative;border-radius:8px;box-shadow:0 0 0 1px #cfd8de}.shot img{position:absolute;clip-path:none}.shot{overflow:visible}.shot .clip{position:absolute;inset:0;overflow:hidden;border-radius:8px}
.box{position:absolute;border:4px solid #e5322d;border-radius:7px}.box b,.num{position:absolute;width:30px;height:30px;border-radius:50%;background:#e5322d;color:#fff;font:700 17px/30px "Hiragino Sans";text-align:center}.tl b{left:-17px;top:-17px}.tr b{right:-17px;top:-17px}.l b{left:-42px;top:50%;margin-top:-15px}.stack{display:flex;flex-direction:column;align-items:center;gap:22px}a{color:#014262;font-weight:600;font-size:14px;white-space:nowrap}h2,h3,h4,p,.note{word-break:auto-phrase;text-wrap:pretty}.bl b{left:-17px;bottom:-17px}
ol{list-style:none;counter-reset:s}li{counter-increment:s;position:relative;padding-left:44px;margin-bottom:22px}li:before{content:counter(s);position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;background:#e5322d;color:#fff;font:700 17px/30px "Hiragino Sans";text-align:center}
li h3{font-size:19px;line-height:1.5;font-weight:700}li p{font-size:16px;line-height:1.65;color:#43535e;margin-top:4px}.note{background:#f1f6f7;border-radius:8px;padding:14px 16px;font-size:15px;line-height:1.7;margin-top:26px;overflow-wrap:anywhere}
footer{position:absolute;left:52px;right:52px;bottom:24px;display:flex;justify-content:space-between;font-size:13px;color:#6b7a84}
.cover{background:#014262;color:#fff;display:flex;align-items:center;gap:70px;padding:0 80px}.cover>div:first-child{width:470px}.logo{background:#fff;border-radius:16px;padding:26px 32px;display:inline-block}.logo svg{height:84px;width:auto;display:block}.cover h1{font-size:50px;margin-top:38px}.cover>div>p{font-size:20px;margin-top:16px;color:#cfe9ea}.toc{flex:1}.toc div{display:flex;align-items:center;gap:20px;padding:22px 0;border-bottom:1px solid #ffffff38}.toc div>b{font-size:34px;color:#7fdcda;width:34px}.toc span{flex:1}.toc h3{font-size:23px}.toc p{font-size:16px;color:#cfe9ea;margin-top:6px}.toc em{font-style:normal;font-size:16px}.toc .req{margin-top:28px}
.draw{width:720px}.move{display:flex;justify-content:center;align-items:center;gap:36px}.ic{text-align:center;font-size:16px;width:140px}.ic img,.folder{width:96px;height:96px;display:block;margin:0 auto 8px;filter:drop-shadow(0 1px 3px #0003)}.folder{background:#6cc3ee;border-radius:12px;color:#fff;font:700 48px/96px Helvetica}.arrow{position:relative;padding-top:20px}.arrow .num{left:44px;top:-16px}
.alert{width:420px;margin:30px auto 16px;border-radius:16px;background:#f3f3f5;box-shadow:0 6px 26px #0003;padding:20px 28px;text-align:center}.alert img{width:52px}.alert h4{font-size:16px;line-height:1.55;margin:8px 0}.alert p{font-size:14px;line-height:1.6}.btns{display:flex;gap:14px;margin-top:16px}.btns i{flex:1;font-style:normal;background:#dcdce0;border-radius:8px;padding:9px;font-size:15px;position:relative}.btns .go{outline:4px solid #e5322d;outline-offset:3px}.go .num{right:-20px;top:-20px}.draw small{display:block;text-align:center;font-size:14px;color:#6b7a84}
.assets{width:700px}.assets h4{font-size:20px;margin-bottom:14px}.assets ul{list-style:none;border:1px solid #cfd8de;border-radius:8px}.assets li{padding:15px 20px;margin:0;border-top:1px solid #e1e7ea;color:#0a5bd0;font-size:17px;font-weight:600;position:relative}.assets li:first-child{border:0}.assets li:before{display:none}.assets .on{outline:4px solid #e5322d;outline-offset:1px;border-radius:7px;z-index:1}.assets .num{right:-17px;top:-17px}.assets small{margin-top:18px}
.faq{display:grid;grid-template-columns:1fr 1fr;gap:0 56px;margin-top:34px}.faq div{border-top:2px solid #01b3b1;padding:20px 0;min-height:164px}.faq h3{font-size:20px;color:#014262}.faq p{font-size:16px;line-height:1.75;margin-top:8px}`
  const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><base href="${base}"><title>Unuhi かんたんガイド</title><style>${css}</style><body>${cover}${pages.join('')}</body></html>`
  return { html, count: n, used }
}
