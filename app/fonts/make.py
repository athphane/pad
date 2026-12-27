"""Makes pad-math.ttf from STIX Two Math.

    python make.py STIXTwoMath-Regular.ttf pad-math.ttf

The app draws a formula glyph by glyph, by number, so every glyph also gets a private character:
U+F0000 plus its number. The line is made very tall because the window clips text to its line, and
integrals and large brackets reach far past an ordinary one.
"""
import sys
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

source, target = sys.argv[1:3]
font = TTFont(source)


def wanted(c):
    return c < 0x2C00 or 0x1D400 <= c < 0x1D800


options = Options()
options.layout_features = []
options.name_IDs = ["*"]
options.glyph_names = False
options.hinting = False
options.drop_tables += ["DSIG", "GSUB", "GPOS", "GDEF", "STAT", "kern"]
subsetter = Subsetter(options)
subsetter.populate(unicodes=[c for c in font.getBestCmap() if wanted(c)])
subsetter.subset(font)

known = font.getBestCmap()
every = dict(known)
for number, glyph in enumerate(font.getGlyphOrder()):
    every[0xF0000 + number] = glyph


def table(platform_encoding, form, cmap):
    t = CmapSubtable.newSubtable(form)
    t.platformID, t.platEncID, t.format = 3, platform_encoding, form
    t.reserved = t.length = t.language = 0
    t.cmap = cmap
    return t


font["cmap"].tables = [table(1, 4, {c: g for c, g in known.items() if c < 0x10000}), table(10, 12, every)]

line = 3 * font["head"].unitsPerEm
font["hhea"].ascent, font["hhea"].descent, font["hhea"].lineGap = line, -line, 0
font["OS/2"].sTypoAscender, font["OS/2"].sTypoDescender, font["OS/2"].sTypoLineGap = line, -line, 0
font["OS/2"].usWinAscent = font["OS/2"].usWinDescent = line

# The licence keeps the original name for the original font.
names = {1: "Pad Math", 3: "Pad Math 1", 4: "Pad Math Regular", 6: "PadMath-Regular", 16: "Pad Math"}
for record in font["name"].names:
    if record.nameID in names:
        record.string = names[record.nameID]
font.save(target)
