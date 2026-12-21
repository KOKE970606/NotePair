from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent
font_file = root.parents[3] / "assets" / "fonts" / "LXGWWenKaiLite-Regular.ttf"
ink = (96, 76, 55)
muted = (142, 117, 85)
cream = (250, 247, 235)

image = Image.new("RGB", (1300, 800), cream)
draw = ImageDraw.Draw(image)
for y in range(170, 780, 76):
    draw.line((66, y, 1234, y), fill=(228, 217, 198), width=2)

f_small = ImageFont.truetype(str(font_file), 30)
f_body = ImageFont.truetype(str(font_file), 44)
f_action = ImageFont.truetype(str(font_file), 66)
f_label = ImageFont.truetype(str(font_file), 24)

draw.text((68, 34), "字体试样 · 霞鹜文楷轻便版", font=f_action, fill=ink)
draw.text((73, 116), "10月18日  星期日  晴", font=f_small, fill=muted)
draw.text((73, 200), "今天下班回家的时候，夕阳刚好落在街道尽头。", font=f_body, fill=ink)
draw.text((73, 279), "路过那家熟悉的面包店，闻到了刚出炉的香味。", font=f_body, fill=ink)
draw.text((73, 358), "我突然觉得，原来生活中有这么多值得记录的小事。", font=f_body, fill=ink)
draw.text((73, 520), "一起上班吧！     下班     加班", font=f_action, fill=ink)
draw.text((73, 680), "用于测试中文日记正文、日期、操作词与数字  06:24:18", font=f_label, fill=muted)
image.save(root / "LXGW-WenKai-Lite-specimen.png")
