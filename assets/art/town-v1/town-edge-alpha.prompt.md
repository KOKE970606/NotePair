# 小镇透明边缘

2026-10-26。使用内置 image_gen，编辑目标为 `town-closed.png`，transparent_background=true。输出复制为同目录 `town-edge-alpha.png`，保留原始底图。

运行时只使用生成图的 alpha，作为关闭/开启两张地图共用的 CSS mask；RGB 不参与显示，因此建筑和道路仍来自原图。原始 PNG 不被覆盖。`journal-scroll-mask.svg` 从 alpha 的下沿提取矢量轮廓，向草地内收 12 个源像素并羽化；纸页在地图后滚动，另叠纸色渐变恢复柔和退场。透明图尺寸 1536×1024，已检查为 RGBA，外角 alpha=0。

原始提示词：

> Edit target: the supplied watercolor town map, a desktop journal header asset. Create a transparent-background version preserving the exact 3:2 canvas, relative coordinates and sizes of the red closed barn on left, cream red-roof cottage on right, branching beige path, trees, sheep, hen, bench, rocks and watercolor pencil style. Change ONLY the outer boundary/background: the entire green grassy town must be a gently irregular hand-torn watercolor island with fully transparent exterior on ALL sides, about 2-3% clear margin at top/left/right; lower boundary follows the EXISTING ragged grassy edge, remove ALL cream/white paper outside that edge and make it true alpha zero. The path ends naturally at the ragged lower edge. No solid rectangle, no white backdrop, no checkerboard painted into artwork, no shadow, no frame, no text, no new objects, no bear. Keep all landmark placements as close as possible to original, because clickable HTML hotspots are overlaid at existing coordinates. Output transparent PNG.
