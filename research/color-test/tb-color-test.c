// Colour test for the Apple Silicon Touch Bar (adpdrm, 60x2008 portrait panel).
//
// Draws test pages straight into a DRM dumb buffer the same way tiny-dfr does
// (XRGB8888, cairo, rotated 90 degrees), so what shows up here is what a
// tiny-dfr fork could show. It takes DRM master on the Touch Bar card, so
// tiny-dfr must be stopped first; run-color-test.sh does that and restarts it.
//
// Usage: tb-color-test [--seconds N] [--page-seconds N] [--page N] [--png DIR]
//   --png DIR  render each page to PNG files instead of the panel (no root needed)

#define _GNU_SOURCE
#include <cairo.h>
#include <dirent.h>
#include <drm_fourcc.h>
#include <fcntl.h>
#include <math.h>
#include <pango/pangocairo.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include <xf86drm.h>
#include <xf86drmMode.h>

#define BACKLIGHT_PATH "/sys/class/backlight/228600000.dsi.0/brightness"
#define TEST_BRIGHTNESS 160
#define BUF_WIDTH 64 // tiny-dfr pads the 60px panel width to 64 for the stride
#define NUM_PAGES 3

static volatile sig_atomic_t stop_requested = 0;
static void on_signal(int sig) {
  (void)sig;
  stop_requested = 1;
}

static double now_s(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec / 1e9;
}

/* ---------- drawing on the logical landscape canvas (W x H = 2008 x 60) ---------- */

static void set_hex(cairo_t *cr, uint32_t hex, double alpha) {
  cairo_set_source_rgba(cr, ((hex >> 16) & 0xff) / 255.0, ((hex >> 8) & 0xff) / 255.0,
                        (hex & 0xff) / 255.0, alpha);
}

static void rounded_rect(cairo_t *cr, double x, double y, double w, double h, double r) {
  cairo_new_sub_path(cr);
  cairo_arc(cr, x + w - r, y + r, r, -M_PI / 2, 0);
  cairo_arc(cr, x + w - r, y + h - r, r, 0, M_PI / 2);
  cairo_arc(cr, x + r, y + h - r, r, M_PI / 2, M_PI);
  cairo_arc(cr, x + r, y + r, r, M_PI, 3 * M_PI / 2);
  cairo_close_path(cr);
}

// Pango gives font fallback, so CJK and colour emoji glyphs render too.
// Draws `text` vertically centred on `cy` starting at `x`; returns its width.
static double text_at(cairo_t *cr, const char *text, const char *font, double x, double cy,
                      uint32_t color, bool draw) {
  PangoLayout *layout = pango_cairo_create_layout(cr);
  PangoFontDescription *desc = pango_font_description_from_string(font);
  pango_layout_set_font_description(layout, desc);
  pango_font_description_free(desc);
  pango_layout_set_text(layout, text, -1);
  int w, h;
  pango_layout_get_pixel_size(layout, &w, &h);
  if (draw) {
    set_hex(cr, color, 1.0);
    cairo_move_to(cr, x, cy - h / 2.0);
    pango_cairo_show_layout(cr, layout);
  }
  g_object_unref(layout);
  return w;
}

static void hsv_to_rgb(double h, double *r, double *g, double *b) {
  double i = floor(h * 6), f = h * 6 - i;
  switch ((int)i % 6) {
  case 0: *r = 1, *g = f, *b = 0; break;
  case 1: *r = 1 - f, *g = 1, *b = 0; break;
  case 2: *r = 0, *g = 1, *b = f; break;
  case 3: *r = 0, *g = 1 - f, *b = 1; break;
  case 4: *r = f, *g = 0, *b = 1; break;
  default: *r = 1, *g = 0, *b = 1 - f; break;
  }
}

// Page 0: labelled pure colours, to catch a swapped red/blue channel.
static void page_swatches(cairo_t *cr, double W, double H) {
  static const struct { const char *label; uint32_t color; } sw[] = {
      {"红 RED", 0xFF0000},   {"绿 GREEN", 0x00FF00},   {"蓝 BLUE", 0x0000FF},
      {"黄 YELLOW", 0xFFFF00}, {"青 CYAN", 0x00FFFF},   {"品 MAGENTA", 0xFF00FF},
      {"橙 ORANGE", 0xFF8000}, {"紫 PURPLE", 0x8000FF}, {"白 WHITE", 0xFFFFFF},
      {"灰 GRAY", 0x808080},
  };
  const int n = sizeof(sw) / sizeof(sw[0]);
  const double gap = 8, bw = (W - 16 - gap * (n - 1)) / n;
  for (int i = 0; i < n; i++) {
    double x = 8 + i * (bw + gap);
    rounded_rect(cr, x, 4, bw, H - 8, 8);
    set_hex(cr, sw[i].color, 1.0);
    cairo_fill(cr);
    uint32_t c = sw[i].color;
    double luma = 0.299 * ((c >> 16) & 0xff) + 0.587 * ((c >> 8) & 0xff) + 0.114 * (c & 0xff);
    uint32_t ink = luma > 140 ? 0x000000 : 0xFFFFFF;
    double tw = text_at(cr, sw[i].label, "Sans Bold 22px", 0, 0, ink, false);
    text_at(cr, sw[i].label, "Sans Bold 22px", x + (bw - tw) / 2, H / 2, ink, true);
  }
}

// Page 1: hue sweep plus black-to-full ramps, to judge bit depth and banding.
static void page_gradients(cairo_t *cr, double W, double H) {
  const double bh = H / 5.0;
  cairo_pattern_t *p = cairo_pattern_create_linear(0, 0, W, 0);
  for (int i = 0; i <= 24; i++) {
    double r, g, b;
    hsv_to_rgb(i / 24.0, &r, &g, &b);
    cairo_pattern_add_color_stop_rgb(p, i / 24.0, r, g, b);
  }
  cairo_rectangle(cr, 0, 0, W, bh);
  cairo_set_source(cr, p);
  cairo_fill(cr);
  cairo_pattern_destroy(p);

  static const uint32_t ends[] = {0xFF0000, 0x00FF00, 0x0000FF, 0xFFFFFF};
  for (int i = 0; i < 4; i++) {
    p = cairo_pattern_create_linear(0, 0, W, 0);
    cairo_pattern_add_color_stop_rgb(p, 0, 0, 0, 0);
    uint32_t c = ends[i];
    cairo_pattern_add_color_stop_rgb(p, 1, ((c >> 16) & 0xff) / 255.0, ((c >> 8) & 0xff) / 255.0,
                                     (c & 0xff) / 255.0);
    cairo_rectangle(cr, 0, (i + 1) * bh, W, bh);
    cairo_set_source(cr, p);
    cairo_fill(cr);
    cairo_pattern_destroy(p);
  }
}

// Page 2: a mock-up of the planned agent-status widget, animated.
enum agent_kind { WORKING, BLOCKED, DONE, IDLE };
static void page_mockup(cairo_t *cr, double W, double H, double t) {
  static const struct {
    const char *name;
    const char *state;
    uint32_t color;
    enum agent_kind kind;
  } agents[] = {
      {"scorpionfish", "运行中", 0xFFB020, WORKING},
      {"media-nas", "等待授权", 0xFF453A, BLOCKED},
      {"ai-coding", "完成", 0x32D74B, DONE},
      {"Claude-gate", "空闲", 0x8E8E93, IDLE},
  };
  const double cy = H / 2, top = H * 0.15, bot = H * 0.85;

  // An esc key drawn the way tiny-dfr draws its buttons, for comparison.
  rounded_rect(cr, 8, top, 110, bot - top, 8);
  cairo_set_source_rgb(cr, 0.2, 0.2, 0.2);
  cairo_fill(cr);
  double ew = text_at(cr, "esc", "Sans Bold 26px", 0, 0, 0xFFFFFF, false);
  text_at(cr, "esc", "Sans Bold 26px", 8 + (110 - ew) / 2, cy, 0xFFFFFF, true);

  double x = 8 + 110 + 16;
  for (size_t i = 0; i < sizeof(agents) / sizeof(agents[0]); i++) {
    char state[64];
    if (agents[i].kind == WORKING) {
      int secs = 192 + (int)t;
      snprintf(state, sizeof state, "%s %d:%02d", agents[i].state, secs / 60, secs % 60);
    } else {
      snprintf(state, sizeof state, "%s", agents[i].state);
    }
    double nw = text_at(cr, agents[i].name, "Sans Bold 24px", 0, 0, 0, false);
    double sw = text_at(cr, state, "Sans 22px", 0, 0, 0, false);
    double pw = 14 + 20 + 10 + nw + 12 + sw + 16;
    bool blocked = agents[i].kind == BLOCKED;
    bool blink_on = fmod(t, 1.0) < 0.6;

    rounded_rect(cr, x, 5, pw, H - 10, 14);
    set_hex(cr, agents[i].color, blocked ? (blink_on ? 0.85 : 0.25) : 0.18);
    cairo_fill_preserve(cr);
    set_hex(cr, agents[i].color, 0.9);
    cairo_set_line_width(cr, 2);
    cairo_stroke(cr);

    double dx = x + 14 + 10;
    switch (agents[i].kind) {
    case WORKING: {
      double a = t * 2 * M_PI * 1.2;
      cairo_new_path(cr);
      cairo_arc(cr, dx, cy, 8, a, a + 1.5 * M_PI);
      set_hex(cr, agents[i].color, 1.0);
      cairo_set_line_width(cr, 3.5);
      cairo_stroke(cr);
      break;
    }
    case BLOCKED:
      cairo_arc(cr, dx, cy, 9, 0, 2 * M_PI);
      cairo_set_source_rgb(cr, 1, 1, 1);
      cairo_fill(cr);
      break;
    case DONE:
      cairo_arc(cr, dx, cy, 9, 0, 2 * M_PI);
      set_hex(cr, agents[i].color, 1.0);
      cairo_fill(cr);
      break;
    case IDLE:
      cairo_arc(cr, dx, cy, 8, 0, 2 * M_PI);
      set_hex(cr, agents[i].color, 1.0);
      cairo_set_line_width(cr, 2.5);
      cairo_stroke(cr);
      break;
    }
    double tx = x + 14 + 20 + 10;
    text_at(cr, agents[i].name, "Sans Bold 24px", tx, cy, 0xFFFFFF, true);
    text_at(cr, state, "Sans 22px", tx + nw + 12, cy, blocked ? 0xFFFFFF : agents[i].color, true);
    x += pw + 12;
  }

  // Colour emoji through font fallback (Noto Color Emoji).
  x += 8;
  x += text_at(cr, "🤖 ✅ ⚠️ 🟡 🔴 🟢", "Sans 28px", x, cy, 0xFFFFFF, true);

  // A usage bar with a green-to-red gradient, right-aligned if it fits.
  const double bw = 220, bx = W - 8 - bw;
  if (bx > x + 16) {
    double frac = 0.5 + 0.45 * sin(t * 0.8);
    cairo_pattern_t *p = cairo_pattern_create_linear(bx, 0, bx + bw, 0);
    cairo_pattern_add_color_stop_rgb(p, 0, 0.2, 0.84, 0.3);
    cairo_pattern_add_color_stop_rgb(p, 0.6, 1.0, 0.7, 0.1);
    cairo_pattern_add_color_stop_rgb(p, 1, 1.0, 0.27, 0.23);
    rounded_rect(cr, bx, cy + 6, bw, 12, 6);
    cairo_set_source_rgb(cr, 0.15, 0.15, 0.15);
    cairo_fill(cr);
    rounded_rect(cr, bx, cy + 6, bw * frac, 12, 6);
    cairo_set_source(cr, p);
    cairo_fill(cr);
    cairo_pattern_destroy(p);
    char label[32];
    snprintf(label, sizeof label, "ctx %d%%", (int)(frac * 100));
    text_at(cr, label, "Sans Bold 18px", bx, cy - 12, 0xDDDDDD, true);
  }
}

static const char *page_desc[NUM_PAGES] = {
    "纯色色块：确认标着「红 RED」的块是红色、「蓝 BLUE」是蓝色（若红蓝对调说明通道顺序反了）",
    "渐变：第 1 行色相彩虹，下面 4 行是黑→红/绿/蓝/白，看是否平滑、有无明显色阶",
    "方案 B 效果预览：agent 状态胶囊（转圈、红色闪烁、计时）、彩色 emoji、渐变进度条",
};

static void render_page(cairo_t *cr, int page, double t, double W, double H) {
  cairo_set_source_rgb(cr, 0, 0, 0);
  cairo_paint(cr);
  switch (page) {
  case 0: page_swatches(cr, W, H); break;
  case 1: page_gradients(cr, W, H); break;
  default: page_mockup(cr, W, H, t); break;
  }
}

/* ---------- PNG preview (no hardware) ---------- */

static int write_pngs(const char *dir) {
  const int W = 2008, H = 60, gap = 10;
  cairo_surface_t *all =
      cairo_image_surface_create(CAIRO_FORMAT_ARGB32, W, NUM_PAGES * H + (NUM_PAGES - 1) * gap);
  cairo_t *acr = cairo_create(all);
  cairo_set_source_rgb(acr, 0.35, 0.35, 0.35);
  cairo_paint(acr);
  for (int page = 0; page < NUM_PAGES; page++) {
    cairo_surface_t *s = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, W, H);
    cairo_t *cr = cairo_create(s);
    render_page(cr, page, 0.3, W, H);
    cairo_destroy(cr);
    char path[4096];
    snprintf(path, sizeof path, "%s/page-%d.png", dir, page);
    if (cairo_surface_write_to_png(s, path) != CAIRO_STATUS_SUCCESS) {
      fprintf(stderr, "cannot write %s\n", path);
      return 1;
    }
    cairo_set_source_surface(acr, s, 0, page * (H + gap));
    cairo_paint(acr);
    cairo_surface_destroy(s);
    printf("wrote %s\n", path);
  }
  cairo_destroy(acr);
  char path[4096];
  snprintf(path, sizeof path, "%s/preview.png", dir);
  cairo_surface_write_to_png(all, path);
  cairo_surface_destroy(all);
  printf("wrote %s\n", path);
  return 0;
}

/* ---------- DRM ---------- */

struct touchbar {
  int fd;
  uint32_t conn_id, crtc_id, plane_id, fb_id, handle, pitch;
  uint64_t size;
  uint8_t *map;
  drmModeModeInfo mode;
};

static uint32_t find_prop(int fd, uint32_t obj, uint32_t type, const char *name) {
  drmModeObjectProperties *props = drmModeObjectGetProperties(fd, obj, type);
  uint32_t id = 0;
  if (!props) return 0;
  for (uint32_t i = 0; i < props->count_props && !id; i++) {
    drmModePropertyRes *p = drmModeGetProperty(fd, props->props[i]);
    if (p && strcmp(p->name, name) == 0) id = p->prop_id;
    drmModeFreeProperty(p);
  }
  drmModeFreeObjectProperties(props);
  return id;
}

// Picks the card whose connected connector is tall and thin, as tiny-dfr does.
static bool probe_card(const char *path, struct touchbar *tb) {
  int fd = open(path, O_RDWR | O_CLOEXEC);
  if (fd < 0) return false;
  if (drmSetClientCap(fd, DRM_CLIENT_CAP_UNIVERSAL_PLANES, 1) ||
      drmSetClientCap(fd, DRM_CLIENT_CAP_ATOMIC, 1)) {
    close(fd);
    return false;
  }
  drmModeRes *res = drmModeGetResources(fd);
  bool found = false;
  for (int i = 0; res && i < res->count_connectors && !found; i++) {
    drmModeConnector *c = drmModeGetConnector(fd, res->connectors[i]);
    if (c && c->connection == DRM_MODE_CONNECTED && c->count_modes > 0 &&
        c->modes[0].hdisplay > 0 && c->modes[0].vdisplay / c->modes[0].hdisplay >= 30 &&
        res->count_crtcs > 0) {
      tb->conn_id = c->connector_id;
      tb->mode = c->modes[0];
      tb->crtc_id = res->crtcs[0];
      found = true;
    }
    drmModeFreeConnector(c);
  }
  drmModeFreeResources(res);
  drmModePlaneRes *pres = found ? drmModeGetPlaneResources(fd) : NULL;
  if (pres && pres->count_planes > 0) tb->plane_id = pres->planes[0];
  else found = false;
  drmModeFreePlaneResources(pres);
  if (!found) {
    close(fd);
    return false;
  }
  tb->fd = fd;
  return true;
}

static bool open_touchbar(struct touchbar *tb) {
  DIR *d = opendir("/dev/dri");
  if (!d) return false;
  struct dirent *e;
  bool ok = false;
  while (!ok && (e = readdir(d))) {
    if (strncmp(e->d_name, "card", 4) != 0) continue;
    char path[512];
    snprintf(path, sizeof path, "/dev/dri/%s", e->d_name);
    if (probe_card(path, tb)) {
      printf("Touch Bar: %s, %dx%d\n", path, tb->mode.hdisplay, tb->mode.vdisplay);
      ok = true;
    }
  }
  closedir(d);
  return ok;
}

static bool setup_scanout(struct touchbar *tb) {
  int fd = tb->fd;
  // tiny-dfr may still be letting go of the card right after systemctl stop.
  int tries = 0;
  while (drmSetMaster(fd) != 0) {
    if (++tries > 30) {
      perror("drmSetMaster (is tiny-dfr still running?)");
      return false;
    }
    usleep(100000);
  }

  struct drm_mode_create_dumb creq = {.width = BUF_WIDTH, .height = tb->mode.vdisplay, .bpp = 32};
  if (drmIoctl(fd, DRM_IOCTL_MODE_CREATE_DUMB, &creq)) {
    perror("CREATE_DUMB");
    return false;
  }
  tb->handle = creq.handle;
  tb->pitch = creq.pitch;
  tb->size = creq.size;
  uint32_t handles[4] = {creq.handle}, pitches[4] = {creq.pitch}, offsets[4] = {0};
  if (drmModeAddFB2(fd, creq.width, creq.height, DRM_FORMAT_XRGB8888, handles, pitches, offsets,
                    &tb->fb_id, 0)) {
    perror("AddFB2");
    return false;
  }
  struct drm_mode_map_dumb mreq = {.handle = creq.handle};
  if (drmIoctl(fd, DRM_IOCTL_MODE_MAP_DUMB, &mreq)) {
    perror("MAP_DUMB");
    return false;
  }
  tb->map = mmap(NULL, creq.size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, mreq.offset);
  if (tb->map == MAP_FAILED) {
    perror("mmap");
    return false;
  }
  memset(tb->map, 0, creq.size);

  uint32_t blob;
  if (drmModeCreatePropertyBlob(fd, &tb->mode, sizeof tb->mode, &blob)) {
    perror("CreatePropertyBlob");
    return false;
  }
  drmModeAtomicReq *req = drmModeAtomicAlloc();
  const struct {
    uint32_t obj, type;
    const char *name;
    uint64_t value;
  } props[] = {
      {tb->conn_id, DRM_MODE_OBJECT_CONNECTOR, "CRTC_ID", tb->crtc_id},
      {tb->crtc_id, DRM_MODE_OBJECT_CRTC, "MODE_ID", blob},
      {tb->crtc_id, DRM_MODE_OBJECT_CRTC, "ACTIVE", 1},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "FB_ID", tb->fb_id},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "CRTC_ID", tb->crtc_id},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "SRC_X", 0},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "SRC_Y", 0},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "SRC_W", (uint64_t)tb->mode.hdisplay << 16},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "SRC_H", (uint64_t)tb->mode.vdisplay << 16},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "CRTC_X", 0},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "CRTC_Y", 0},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "CRTC_W", tb->mode.hdisplay},
      {tb->plane_id, DRM_MODE_OBJECT_PLANE, "CRTC_H", tb->mode.vdisplay},
  };
  for (size_t i = 0; i < sizeof props / sizeof props[0]; i++) {
    uint32_t id = find_prop(fd, props[i].obj, props[i].type, props[i].name);
    if (!id) {
      fprintf(stderr, "DRM property %s not found\n", props[i].name);
      drmModeAtomicFree(req);
      return false;
    }
    drmModeAtomicAddProperty(req, props[i].obj, id, props[i].value);
  }
  int ret = drmModeAtomicCommit(fd, req, DRM_MODE_ATOMIC_ALLOW_MODESET, NULL);
  drmModeAtomicFree(req);
  if (ret) {
    perror("AtomicCommit");
    return false;
  }
  return true;
}

static void present(struct touchbar *tb, cairo_surface_t *s) {
  cairo_surface_flush(s);
  const uint8_t *data = cairo_image_surface_get_data(s);
  int stride = cairo_image_surface_get_stride(s);
  for (int y = 0; y < tb->mode.vdisplay; y++)
    memcpy(tb->map + (size_t)y * tb->pitch, data + (size_t)y * stride, BUF_WIDTH * 4);
  drmModeClip clip = {.x1 = 0, .y1 = 0, .x2 = tb->mode.hdisplay, .y2 = tb->mode.vdisplay};
  drmModeDirtyFB(tb->fd, tb->fb_id, &clip, 1);
}

static void teardown(struct touchbar *tb) {
  if (tb->map && tb->map != MAP_FAILED) munmap(tb->map, tb->size);
  if (tb->fb_id) drmModeRmFB(tb->fd, tb->fb_id);
  if (tb->handle) {
    struct drm_mode_destroy_dumb dreq = {.handle = tb->handle};
    drmIoctl(tb->fd, DRM_IOCTL_MODE_DESTROY_DUMB, &dreq);
  }
  drmDropMaster(tb->fd);
  close(tb->fd);
}

static int read_int_file(const char *path) {
  FILE *f = fopen(path, "r");
  int v = -1;
  if (f) {
    if (fscanf(f, "%d", &v) != 1) v = -1;
    fclose(f);
  }
  return v;
}

static void write_int_file(const char *path, int v) {
  FILE *f = fopen(path, "w");
  if (f) {
    fprintf(f, "%d\n", v);
    fclose(f);
  }
}

int main(int argc, char **argv) {
  double seconds = 45, page_seconds = 15;
  int fixed_page = -1;
  const char *png_dir = NULL;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--seconds") && i + 1 < argc) seconds = atof(argv[++i]);
    else if (!strcmp(argv[i], "--page-seconds") && i + 1 < argc) page_seconds = atof(argv[++i]);
    else if (!strcmp(argv[i], "--page") && i + 1 < argc) fixed_page = atoi(argv[++i]) % NUM_PAGES;
    else if (!strcmp(argv[i], "--png") && i + 1 < argc) png_dir = argv[++i];
    else {
      fprintf(stderr, "usage: %s [--seconds N] [--page-seconds N] [--page N] [--png DIR]\n", argv[0]);
      return 2;
    }
  }
  if (png_dir) return write_pngs(png_dir);

  if (geteuid() != 0) {
    fprintf(stderr, "needs root: run it through run-color-test.sh with sudo\n");
    return 1;
  }
  signal(SIGINT, on_signal);
  signal(SIGTERM, on_signal);

  struct touchbar tb = {0};
  if (!open_touchbar(&tb)) {
    fprintf(stderr, "no Touch Bar DRM device found\n");
    return 1;
  }
  if (!setup_scanout(&tb)) {
    teardown(&tb);
    return 1;
  }
  int old_brightness = read_int_file(BACKLIGHT_PATH);
  write_int_file(BACKLIGHT_PATH, TEST_BRIGHTNESS);

  const double W = tb.mode.vdisplay, H = tb.mode.hdisplay;
  cairo_surface_t *s = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, BUF_WIDTH, tb.mode.vdisplay);
  const double t0 = now_s();
  int shown = -1;
  while (!stop_requested) {
    double t = now_s() - t0;
    if (t >= seconds) break;
    int page = fixed_page >= 0 ? fixed_page : (int)(t / page_seconds) % NUM_PAGES;
    if (page != shown) {
      printf("[%4.0fs] 第 %d/%d 页：%s\n", t, page + 1, NUM_PAGES, page_desc[page]);
      fflush(stdout);
      shown = page;
    }
    cairo_t *cr = cairo_create(s);
    // Same transform as tiny-dfr: logical landscape (x along 2008px) onto the portrait panel.
    cairo_translate(cr, H, 0);
    cairo_rotate(cr, M_PI / 2);
    render_page(cr, page, t, W, H);
    cairo_destroy(cr);
    present(&tb, s);
    usleep(50000);
  }

  cairo_surface_destroy(s);
  if (old_brightness >= 0) write_int_file(BACKLIGHT_PATH, old_brightness);
  teardown(&tb);
  printf("done\n");
  return 0;
}
