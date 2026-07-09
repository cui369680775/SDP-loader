//go:build ignore

package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"math"
	"os"
	"path/filepath"
)

func main() {
	root := filepath.Join("gui-modern", "src-tauri", "icons")
	out := filepath.Join(root, "icon.ico")
	_ = os.MkdirAll(root, 0o755)
	if data, err := os.ReadFile(out); err == nil {
		_ = os.WriteFile(filepath.Join(root, "icon.previous.ico"), data, 0o644)
	}
	sizes := []int{16, 24, 32, 48, 64, 128}
	var images []*image.RGBA
	for _, size := range sizes {
		images = append(images, renderImage(size))
	}
	if err := writeICO(out, sizes, images); err != nil {
		panic(err)
	}
}

func renderImage(size int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	drawRoundedRect(img, 0.09, 0.09, 0.82, 0.82, 0.19, color.RGBA{18, 107, 255, 255})
	drawRoundedRect(img, 0.09, 0.09, 0.82, 0.82, 0.19, color.RGBA{22, 179, 155, 52})

	drawStroke(img, []point{{.28, .64}, {.37, .60}, {.47, .63}, {.53, .67}, {.65, .70}, {.73, .61}, {.77, .51}, {.72, .44}, {.62, .41}, {.47, .38}, {.35, .35}, {.32, .27}, {.38, .20}, {.51, .19}, {.61, .23}, {.70, .33}}, 0.145, color.RGBA{205, 235, 255, 108})
	drawStroke(img, []point{{.28, .64}, {.37, .60}, {.47, .63}, {.53, .67}, {.65, .70}, {.73, .61}, {.77, .51}, {.72, .44}, {.62, .41}, {.47, .38}, {.35, .35}, {.32, .27}, {.38, .20}, {.51, .19}, {.61, .23}, {.70, .33}}, 0.092, color.RGBA{255, 255, 255, 255})
	fillPoly(img, []point{{.67, .30}, {.78, .30}, {.69, .38}}, color.RGBA{255, 255, 255, 255})
	drawStroke(img, []point{{.27, .55}, {.38, .55}, {.42, .50}, {.46, .58}, {.50, .46}, {.55, .63}, {.60, .55}, {.74, .55}}, 0.018, color.RGBA{250, 173, 20, 245})
	drawStroke(img, []point{{.24, .75}, {.49, .75}}, 0.02, color.RGBA{255, 255, 255, 240})
	drawStroke(img, []point{{.53, .75}, {.61, .75}}, 0.02, color.RGBA{126, 247, 221, 255})
	drawStroke(img, []point{{.65, .75}, {.77, .75}}, 0.02, color.RGBA{250, 173, 20, 255})
	return img
}

type point struct{ x, y float64 }

func drawRoundedRect(img *image.RGBA, x, y, w, h, r float64, c color.RGBA) {
	b := img.Bounds()
	minX, minY := int(x*float64(b.Dx())), int(y*float64(b.Dy()))
	maxX, maxY := int((x+w)*float64(b.Dx())), int((y+h)*float64(b.Dy()))
	rad := r * float64(b.Dx())
	for py := minY; py < maxY; py++ {
		for px := minX; px < maxX; px++ {
			cx := math.Max(float64(minX)+rad, math.Min(float64(px), float64(maxX)-rad))
			cy := math.Max(float64(minY)+rad, math.Min(float64(py), float64(maxY)-rad))
			if math.Hypot(float64(px)-cx, float64(py)-cy) <= rad {
				blend(img, px, py, c)
			}
		}
	}
}

func drawStroke(img *image.RGBA, pts []point, width float64, c color.RGBA) {
	if len(pts) < 2 {
		return
	}
	r := width * float64(img.Bounds().Dx()) / 2
	for i := 0; i < len(pts)-1; i++ {
		drawSegment(img, pts[i], pts[i+1], r, c)
	}
}

func drawSegment(img *image.RGBA, a, b point, r float64, c color.RGBA) {
	w, h := float64(img.Bounds().Dx()), float64(img.Bounds().Dy())
	ax, ay := a.x*w, a.y*h
	bx, by := b.x*w, b.y*h
	minX := int(math.Max(0, math.Min(ax, bx)-r-1))
	maxX := int(math.Min(w-1, math.Max(ax, bx)+r+1))
	minY := int(math.Max(0, math.Min(ay, by)-r-1))
	maxY := int(math.Min(h-1, math.Max(ay, by)+r+1))
	dx, dy := bx-ax, by-ay
	den := dx*dx + dy*dy
	for y := minY; y <= maxY; y++ {
		for x := minX; x <= maxX; x++ {
			t := 0.0
			if den > 0 {
				t = ((float64(x)-ax)*dx + (float64(y)-ay)*dy) / den
				t = math.Max(0, math.Min(1, t))
			}
			if math.Hypot(float64(x)-(ax+t*dx), float64(y)-(ay+t*dy)) <= r {
				blend(img, x, y, c)
			}
		}
	}
}

func fillPoly(img *image.RGBA, pts []point, c color.RGBA) {
	w, h := float64(img.Bounds().Dx()), float64(img.Bounds().Dy())
	p := make([]point, len(pts))
	for i, pt := range pts {
		p[i] = point{pt.x * w, pt.y * h}
	}
	minX, maxX, minY, maxY := w, 0.0, h, 0.0
	for _, pt := range p {
		minX, maxX = math.Min(minX, pt.x), math.Max(maxX, pt.x)
		minY, maxY = math.Min(minY, pt.y), math.Max(maxY, pt.y)
	}
	for y := int(minY); y <= int(maxY); y++ {
		for x := int(minX); x <= int(maxX); x++ {
			inside := false
			j := len(p) - 1
			for i := range p {
				if ((p[i].y > float64(y)) != (p[j].y > float64(y))) && (float64(x) < (p[j].x-p[i].x)*(float64(y)-p[i].y)/(p[j].y-p[i].y)+p[i].x) {
					inside = !inside
				}
				j = i
			}
			if inside {
				blend(img, x, y, c)
			}
		}
	}
}

func blend(img *image.RGBA, x, y int, c color.RGBA) {
	if !(image.Point{X: x, Y: y}.In(img.Bounds())) {
		return
	}
	dst := img.RGBAAt(x, y)
	a := float64(c.A) / 255
	img.SetRGBA(x, y, color.RGBA{
		R: uint8(float64(c.R)*a + float64(dst.R)*(1-a)),
		G: uint8(float64(c.G)*a + float64(dst.G)*(1-a)),
		B: uint8(float64(c.B)*a + float64(dst.B)*(1-a)),
		A: uint8(math.Min(255, float64(c.A)+float64(dst.A)*(1-a))),
	})
}

func writeICO(path string, sizes []int, images []*image.RGBA) error {
	var buf bytes.Buffer
	_ = binary.Write(&buf, binary.LittleEndian, uint16(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(len(images)))
	entries := make([][]byte, len(images))
	offset := 6 + 16*len(images)
	for i, img := range images {
		entries[i] = encodeDIB(img)
		s := sizes[i]
		buf.WriteByte(byte(s))
		buf.WriteByte(byte(s))
		buf.WriteByte(0)
		buf.WriteByte(0)
		_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
		_ = binary.Write(&buf, binary.LittleEndian, uint16(32))
		_ = binary.Write(&buf, binary.LittleEndian, uint32(len(entries[i])))
		_ = binary.Write(&buf, binary.LittleEndian, uint32(offset))
		offset += len(entries[i])
	}
	for _, data := range entries {
		buf.Write(data)
	}
	return os.WriteFile(path, buf.Bytes(), 0o644)
}

func encodeDIB(img *image.RGBA) []byte {
	size := img.Bounds().Dx()
	var buf bytes.Buffer
	_ = binary.Write(&buf, binary.LittleEndian, uint32(40))
	_ = binary.Write(&buf, binary.LittleEndian, int32(size))
	_ = binary.Write(&buf, binary.LittleEndian, int32(size*2))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(32))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(size*size*4))
	_ = binary.Write(&buf, binary.LittleEndian, int32(0))
	_ = binary.Write(&buf, binary.LittleEndian, int32(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))
	for y := size - 1; y >= 0; y-- {
		for x := 0; x < size; x++ {
			c := img.RGBAAt(x, y)
			buf.WriteByte(c.B)
			buf.WriteByte(c.G)
			buf.WriteByte(c.R)
			buf.WriteByte(c.A)
		}
	}
	maskStride := ((size + 31) / 32) * 4
	buf.Write(make([]byte, maskStride*size))
	return buf.Bytes()
}
