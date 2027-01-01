# AiJi 的句子卡片与海岸版画

从时间线或记录详情点分享图标，预览第一句。对 AI 回答点「做成卡片」默认带入全文，选中一段再点可只用选中的文字。点「选句」可点选多句、只选一句、全选、清空和撤销。点「编辑文字」可以改写并手动换行。选中的文字只用于本次制卡。没有任何记录时，首页「写一句，做张卡片」也能直接使用。

## 为什么这样设计

- [Cubox 的标注分享](https://story.cubox.pro/annotate-sharing)让用户挑选一个片段再决定图片样式。[Readwise 的 Quote Cards](https://wiseup.readwise.io/wiseup-vol-96/)把预览、换模板、保存和分享放到同一条路径。AiJi 从时间线就能进入这个流程。
- [flomo 更新日志](https://help.flomoapp.com/about-us/update.html)记录了图片分享和隐藏内容标签的选择。AiJi 默认排除标签、地点、原始附件、账号信息和 AI 分析。日期和 AiJi 字样可以分别关闭。原有的全文分享和 ZIP 导出仍在详情页「更多」菜单。
- [Bear 的主题](https://bear.app/faq/about-free-and-pro-themes-in-bear/)把文字颜色、背景、细节配套设计。[Day One 的时间线](https://dayoneapp.com/blog/introducing-shared-journals/)让日期与媒体预览成为浏览线索。AiJi 以海岸和雪夜区分亮暗封面，正文优先，记录只在需要时提示处理状态。
- [图怪兽的日签编辑流程](https://818ps.com/canvas/riqian)提供换文案、调整画面和导出。AiJi 精简为四套固定构图，字号依正文长度调整。海帆左对齐，雪夜居中，花信上图下文，信纸保留横线和手写感的波纹。

## 导出与隐私

- `src/ui/quoteCard/` 处理选句、编辑、换行和 Canvas 排版。文字来源为用户正文和已有转写，无可读片段时回退至用户标题，仍为空时打开空白编辑框。连续无标点的长句每 160 个字素拆成一段供选择，全文可跨段。长文自动增加画幅高度，超出一张则分页，按页预览与导出。
- 预览、复制、保存与分享使用同一份 PNG，短句为 1080 × 1350，长文宽度保持 1080。生成过程中禁用导出，连续切换时只接收最后一次渲染。生成不请求 AI，也不上传笔记。系统分享前仍应检查正文是否含有私人信息。
- `src/adapters/quoteImage.ts` 检测 Web Share 的文件能力。不支持时使用下载，浏览器支持写入图片时另提供复制。Android 10 及以上保存到 Pictures/AiJi，较旧 Android 使用系统文件选取器。
- `QuoteImagePlugin.java` 只给接收应用授予单张卡片的临时读取权限。为允许接收应用异步读文件，分享缓存保存在应用私有目录，启动和再次分享时清理超过 24 小时的文件，最多保留 16 张。拉起选择器无法证明对方收到图片。

## 资源

四张插画由内置 imagegen 生成，使用 cwebp 编码为 WebP，位于 `public/print/`。插画不含文字，卡片文字完全由本机绘制。以下保留原始提示词，便于续画同系列。

标题与卡片使用 [Noto Serif SC](https://github.com/google/fonts/tree/main/ofl/notoserifsc) 的 550 字重子集，包含 GB2312 范围的汉字、拉丁字母和常用标点，未覆盖的字形回退到系统字体。[字体许可](../../public/print/OFL.txt)随资源保留。Web 端首次加载并完成 Service Worker 缓存后可离线使用，APK 自带资源。

### coast.webp

```text
Create one very wide panoramic 3:1 landscape illustration for the header of a refined Chinese notebook app. Full bleed flat artwork, not a mockup. A masterfully designed Japanese coastal travel screen print on warm ivory paper with tactile grain, broken screen-printed textures, precise cut paper forms. A tiny elegant white lighthouse, ultramarine roof and one vermilion stripe, perches on a rugged dark cobalt outcrop on the FAR RIGHT. Shimmering sapphire sea with flecks of white light, one little triangular sail, receding pale cyan headlands, a small flat persimmon orange sun, three fine dark birds. The focal lighthouse is at 80% across and mid-height. Sky is the same luminous nearly white paper with a pale airy sky blue cloud fragment high at right. Dramatic sweeping diagonal coastline comes in from bottom right. THE LEFT 48 PERCENT is almost totally empty unprinted ivory sky, pure light blank paper for typography; ocean tapers off into drybrush at left edge. Bottom edge on right blue. Hand-printed book illustration, effortless, fresh and timeless with a few bold shapes and expert restraint. No type, no marks that look like type, no letters, no logo, no frame, no borders, no people.
```

### sail.webp

```text
A collectible artist print for a beautiful minimalist Chinese quotation card, vertical full bleed 4:5 portrait format. Masterful Japanese woodblock and silkscreen illustration. Scene at the BOTTOM ONLY. One small elegant white sailing boat with a tiny bright scarlet pennant crossing sparkling deep ultramarine blue sea, on right at x=69%, y=78%. Long luminous ripples and sun glints in the blue foreground. Layered distant powder blue headlands and a warm orange small disk of the setting sun near left horizon below center, three tiny flying dark gulls. Ocean horizon positioned at y=70 percent. ABOVE this the entire upper 60 percent is pristine, airy and almost WHITE ivory paper, intentionally EMPTY negative space for a writer. Delicate visible tooth of thick paper, fine inky dry brush textures on ocean surface, striking asymmetric composition, simple graphic flat shapes with astonishing detail. Looks like a limited edition handprinted art print, a sense of discovery and solitude. No gradients on paper, no border, no text, no signature, no writing, no watermark, no frame or mockup.
```

### night.webp

```text
One beautiful vertical full bleed portrait 4:5 fine art print. A remote little cabin, one glowing golden window, tucked under snowy blue pines on a ridge in the bottom right, a few foot prints curving through pale periwinkle snow in foreground, winter night, distant overlapping indigo mountains, a wafer-thin warm yellow crescent moon at upper right. Hand-painted silkscreen book illustration in rich inky nocturne blues and deep navy with tiny touches of warm butter yellow. Mountain silhouettes and the small warm focal cabin strictly in the BOTTOM 32 percent. Entire top 65 percent deep uniform almost-black midnight blue sky, very sparse tiny faint stars with a restrained subtle paper grain, lots of expansive DARK NEGATIVE SPACE for a writer, no galaxy, no aurora. Art directed, analog print, intimate, strong modern graphic shapes with detailed rough edges like a vintage Swiss illustrated winter poster, sophisticated, no lettering, no signs, no text at all, no signature, no watermark, no border, no mockup.
```

### bloom.webp

```text
Single full bleed landscape 3:2 still life art print of huge coral and vivid orange poppies in the sun on a buttery pale pink paper background. Flower heads in profile leaning towards the upper left, dancing shapes with flowing leaves. Bold painterly contemporary Japanese gouache and riso botanical artwork, drawn with joy and wit. Deep forest green curving stems and feathery leaves, midnight ink pistils, delicate golden pollen, scarlet vermilion petals that look like folded tissue paper, a few flower buds, close up, an asymmetric cropped composition full of movement. Flowers filling the whole width, glorious morning light, irregular edges, visible printed tooth of handmade paper, tactile painted shapes. Museum shop art postcard. Flat artwork edge to edge. No text, no frame, no signature, no watermark and no border.
```
