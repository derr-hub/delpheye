"""Writes companion/app-icon.svg: the phone app's icon, drawn in more detail (iris fibres, rims, depth)."""
import math, random, sys

out = sys.argv[1]
random.seed(7)
cx, cy = 512, 530
R_IRIS, R_PUPIL = 118, 50

fibres = []
for i in range(120):
    a = i / 120 * math.tau + random.uniform(-0.012, 0.012)
    r0 = R_PUPIL + random.uniform(4, 12)
    r1 = R_IRIS - random.uniform(4, 22)
    bend = random.uniform(-0.06, 0.06)
    x0, y0 = cx + r0 * math.cos(a), cy + r0 * math.sin(a)
    xm, ym = cx + (r0 + r1) / 2 * math.cos(a + bend), cy + (r0 + r1) / 2 * math.sin(a + bend)
    x1, y1 = cx + r1 * math.cos(a), cy + r1 * math.sin(a)
    op = random.uniform(0.22, 0.6)
    w = random.uniform(1.6, 3.4)
    col = "#BFE6FF" if i % 3 else "#A9B6FF"
    fibres.append(f'<path d="M{x0:.1f} {y0:.1f}Q{xm:.1f} {ym:.1f} {x1:.1f} {y1:.1f}" stroke="{col}" stroke-opacity="{op:.2f}" stroke-width="{w:.1f}"/>')

eye = "M222 530s108-188 290-188 290 188 290 188-108 188-290 188-290-188-290-188Z"
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <!-- DelphEye Companion: the PC app's eye, carried to the phone, drawn in detail — an iris of fine fibres
       around a deep pupil, a two-tone rim, a soft glow on deep slate, and two arcs of its link to the home.
       Full-bleed for Android's adaptive shapes; everything that matters sits inside the safe zone.
       Made by companion/scripts/make_icon.py (iris fibres from a fixed seed): change the script, not this file. -->
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="#202938"/>
      <stop offset="0.55" stop-color="#121821"/>
      <stop offset="1" stop-color="#0A0D12"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#64B9F5" stop-opacity="0.34"/>
      <stop offset="0.6" stop-color="#7C8FFF" stop-opacity="0.08"/>
      <stop offset="1" stop-color="#64B9F5" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6CC2F8"/>
      <stop offset="0.5" stop-color="#6FA6FB"/>
      <stop offset="1" stop-color="#8A7CFF"/>
    </linearGradient>
    <linearGradient id="rimLight" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.55"/>
      <stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="white" cx="0.5" cy="0.45" r="0.6">
      <stop offset="0" stop-color="#1C2533"/>
      <stop offset="1" stop-color="#0E131B"/>
    </radialGradient>
    <radialGradient id="iris" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0.38" stop-color="#2E6FB8"/>
      <stop offset="0.7" stop-color="#4C8FE0"/>
      <stop offset="0.92" stop-color="#6B78F0"/>
      <stop offset="1" stop-color="#2A2F66"/>
    </radialGradient>
    <radialGradient id="pupil" cx="0.45" cy="0.4" r="0.6">
      <stop offset="0" stop-color="#141A26"/>
      <stop offset="1" stop-color="#05070B"/>
    </radialGradient>
    <clipPath id="inside"><path d="{eye}"/></clipPath>
  </defs>
  <rect width="1024" height="1024" fill="url(#bg)"/>
  <circle cx="{cx}" cy="{cy}" r="380" fill="url(#glow)"/>
  <!-- The eye's white, darkened: the iris glows out of it. -->
  <path d="{eye}" fill="url(#white)"/>
  <g clip-path="url(#inside)">
    <circle cx="{cx}" cy="{cy}" r="{R_IRIS}" fill="url(#iris)"/>
    <g fill="none" stroke-linecap="round">
      {chr(10).join("      " + f for f in fibres).strip()}
    </g>
    <circle cx="{cx}" cy="{cy}" r="{R_IRIS - 2}" fill="none" stroke="#1B2150" stroke-width="5" stroke-opacity="0.9"/>
    <circle cx="{cx}" cy="{cy}" r="{R_PUPIL + 9}" fill="none" stroke="#9FD8FF" stroke-width="3" stroke-opacity="0.35"/>
    <circle cx="{cx}" cy="{cy}" r="{R_PUPIL}" fill="url(#pupil)"/>
    <!-- The upper lid's shadow across the iris. -->
    <path d="M222 530s108-188 290-188 290 188 290 188" fill="none" stroke="#06080C" stroke-opacity="0.45" stroke-width="40" transform="translate(0 22)"/>
  </g>
  <circle cx="{cx - 30}" cy="{cy - 34}" r="22" fill="#FFFFFF" fill-opacity="0.92"/>
  <circle cx="{cx + 36}" cy="{cy + 30}" r="8" fill="#FFFFFF" fill-opacity="0.5"/>
  <!-- Two-tone rim: the gradient stroke, a light edge along its top. -->
  <path d="{eye}" fill="none" stroke="url(#rim)" stroke-width="44" stroke-linejoin="round"/>
  <path d="{eye}" fill="none" stroke="url(#rimLight)" stroke-width="10" stroke-linejoin="round" transform="translate(0 -12)"/>
  <!-- The link to the home. -->
  <path d="M624 262a150 150 0 0 1 84 84" fill="none" stroke="#8A7CFF" stroke-width="30" stroke-linecap="round" stroke-opacity="0.92"/>
  <path d="M636 190a226 226 0 0 1 144 144" fill="none" stroke="#64B9F5" stroke-width="30" stroke-linecap="round" stroke-opacity="0.55"/>
</svg>
'''
open(out, "w", encoding="utf-8", newline="\n").write(svg)
print("ok")
