# Kept's icon: a cycle ring on rose, and the plain "Days" calendar icon for discreet mode.
import cairosvg, math

BG = "#b8324f"

def ring(scale=1.0, mono=False):
    s = scale
    cx = cy = 512
    r = 300 * s
    w = 118 * s
    cream = "#ffffff" if mono else "#fbf7f4"
    def arc(a0, a1):
        x0, y0 = cx + r * math.sin(math.radians(a0)), cy - r * math.cos(math.radians(a0))
        x1, y1 = cx + r * math.sin(math.radians(a1)), cy - r * math.cos(math.radians(a1))
        large = 1 if (a1 - a0) % 360 > 180 else 0
        return f"M{x0:.1f} {y0:.1f} A{r:.1f} {r:.1f} 0 {large} 1 {x1:.1f} {y1:.1f}"
    parts = [f'<path d="{arc(8, 262)}" stroke="{cream}" stroke-width="{w:.1f}" fill="none" stroke-linecap="round"/>']
    parts.append(f'<path d="{arc(286, 338)}" stroke="{cream}" stroke-width="{w:.1f}" fill="none" stroke-linecap="round" opacity="{1 if mono else 0.45}"/>')
    # today's marker
    a = math.radians(262)
    parts.append(f'<circle cx="{cx + r*math.sin(a):.1f}" cy="{cy - r*math.cos(a):.1f}" r="{w*0.32:.1f}" fill="{"#000000" if mono else BG}" opacity="{0 if mono else 1}"/>')
    return "".join(parts)

DAYS_BG = "#4f6475"
def calendar(scale=1.0, mono=False):
    s = scale
    X = lambda v: 512 + (v - 512) * s
    W = lambda v: v * s
    c = "#ffffff"
    p = [f'<rect x="{X(232)}" y="{X(262)}" width="{W(560)}" height="{W(520)}" rx="{W(84)}" fill="none" stroke="{c}" stroke-width="{W(56)}"/>',
         f'<path d="M{X(232)} {X(410)} H{X(792)}" stroke="{c}" stroke-width="{W(56)}"/>',
         f'<path d="M{X(378)} {X(200)} V{X(300)} M{X(646)} {X(200)} V{X(300)}" stroke="{c}" stroke-width="{W(56)}" stroke-linecap="round"/>']
    for i in range(3):
        for j in range(2):
            p.append(f'<circle cx="{X(352 + i*160)}" cy="{X(530 + j*130)}" r="{W(30)}" fill="{c}"/>')
    return "".join(p)

def svg(body, bg=None):
    b = f'<rect width="1024" height="1024" fill="{bg}"/>' if bg else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">{b}{body}</svg>'

files = {
    "icon.svg": svg(ring(0.92), BG),
    "icon-fg.svg": svg(ring(0.66)),
    "icon-bg.svg": svg("", BG),
    "icon-mono.svg": svg(ring(0.66, mono=True)),
    "days.svg": svg(calendar(0.92), DAYS_BG),
    "days-fg.svg": svg(calendar(0.66)),
    "days-bg.svg": svg("", DAYS_BG),
    "days-mono.svg": svg(calendar(0.66, mono=True)),
}
for name, content in files.items():
    open(name, "w").write(content)
    cairosvg.svg2png(bytestring=content.encode(), write_to=name.replace(".svg", ".png"), output_width=1024, output_height=1024)
cairosvg.svg2png(bytestring=files["icon.svg"].encode(), write_to="play-icon-512.png", output_width=512, output_height=512)
print("ok")
