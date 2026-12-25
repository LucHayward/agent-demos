// The network of the last act trained once more, by a program that shares no code with the page: in C, in double precision, on the processor.
// Two of the act's checks quote what comes out here. tools/mind.mjs writes the input, compiles this, runs it and sets the numbers side by side.
#ifdef __APPLE__
#include <Accelerate/Accelerate.h>
#else
#include <cblas.h>
#endif
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { N = 256, L = 4, MOST = 96 * 48 };               // neurons in a layer; layers of weights; points in the largest batch
static const int outs[L] = {N, N, N, 3}, ins[L] = {3, N + 1, N + 1, N + 1};      // the last input is always 1: its weights are the biases
static double *W[L], *M[L], *V[L], *G[L], *AVG[L];     // weights, the two moments of Adam, gradient, running average of the weights
static double *A[L], *Z[L], *D[L];                     // for a batch: what goes into a layer, its sums, how far each sum is to blame
static const double HALF_W = 1.4832396974191326, HALF_H = 0.6741998624632421;      // half the picture's width and height: √2.2 and 1/√2.2

static double clamp01(double x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
static double smooth(double a, double b, double x) { double t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); }
static void must(int ok, const char *what) { if (!ok) { fprintf(stderr, "mind.c: %s\n", what); exit(1); } }
static double *room(size_t n) { double *p = calloc(n, sizeof(double)); must(p != NULL, "no memory"); return p; }

/* ── what it learns: a colour for every place (u, v) of a picture ── */
typedef struct { int w, h; float *texels; } Image;
static Image words = {704, 320, NULL}, universe = {1408, 640, NULL};
static void look(const Image *i, double u, double v, double *c) {                  // between four texels, and no farther than the edge
  double x = u * i->w - 0.5, y = v * i->h - 0.5, fx = x - floor(x), fy = y - floor(y); int x0 = (int)floor(x), y0 = (int)floor(y);
  c[0] = c[1] = c[2] = 0;
  for (int j = 0; j < 4; j++) {
    int a = x0 + (j & 1), b = y0 + (j >> 1); a = a < 0 ? 0 : a >= i->w ? i->w - 1 : a; b = b < 0 ? 0 : b >= i->h ? i->h - 1 : b;
    double part = (j & 1 ? fx : 1 - fx) * (j >> 1 ? fy : 1 - fy); const float *t = i->texels + ((size_t)b * i->w + a) * 4;
    for (int k = 0; k < 3; k++) c[k] += part * t[k];
  }
}
static void rings(const Image *none, double u, double v, double *c) {              // rings of colour on 64 × 32 squares
  (void)none; int texel = (int)floor(v * 32) * 64 + (int)floor(u * 64);
  for (int k = 0; k < 3; k++) c[k] = 0.5 + 0.5 * cos(hypot(texel % 64 - 20, texel / 64.0 - 13) * 0.4 + k);
}
typedef void Colour(const Image *, double, double, double *);

/* ── the network: sines of weighted sums, three times over, then three more sums for the colour ── */
static double shift_x(long i) { return fmod(0.5 + i * 0.7548776662466927, 1); }    // where in its square each point of batch i lies (Roberts 2018)
static double shift_y(long i) { return fmod(0.5 + i * 0.5698402909980532, 1); }
static void forward(double *const *w, int gw, int gh, long i) {
  int P = gw * gh;
  for (int b = 0; b < P; b++) {
    A[0][b * 3] = ((b % gw + shift_x(i)) / gw * 2 - 1) * HALF_W; A[0][b * 3 + 1] = ((b / gw + shift_y(i)) / gh * 2 - 1) * HALF_H; A[0][b * 3 + 2] = 1;
  }
  for (int l = 0; l < L; l++) {
    cblas_dgemm(CblasRowMajor, CblasNoTrans, CblasTrans, P, outs[l], ins[l], 1, A[l], ins[l], w[l], ins[l], 0, Z[l], outs[l]);
    if (l < L - 1) for (int b = 0; b < P; b++) {
      for (int n = 0; n < N; n++) A[l + 1][b * (N + 1) + n] = sin(Z[l][b * N + n]);
      A[l + 1][b * (N + 1) + N] = 1;
    }
  }
}
static double error(Colour *colour, const Image *of, int gw, int gh, long i) {     // the mean squared error of a batch, and its derivative in D
  int P = gw * gh; double sum = 0, c[3];
  for (int b = 0; b < P; b++) {
    colour(of, (b % gw + shift_x(i)) / gw, (b / gw + shift_y(i)) / gh, c);
    for (int k = 0; k < 3; k++) { double e = Z[L - 1][b * 3 + k] - c[k]; sum += e * e; D[L - 1][b * 3 + k] = 2 * e / (3 * P); }
  }
  return sum / (3 * P);
}
static void backward(int P) {                                                      // the chain rule, last layer first
  for (int l = L - 1; l > 0; l--) {
    cblas_dgemm(CblasRowMajor, CblasNoTrans, CblasNoTrans, P, N, outs[l], 1, D[l], outs[l], W[l], ins[l], 0, D[l - 1], N);
    for (int i = 0; i < P * N; i++) D[l - 1][i] *= cos(Z[l - 1][i]);
  }
  for (int l = 0; l < L; l++) cblas_dgemm(CblasRowMajor, CblasTrans, CblasNoTrans, outs[l], ins[l], P, 1, D[l], outs[l], A[l], ins[l], 0, G[l], ins[l]);
}

/* ── learning: Adam (Kingma & Ba 2015), and for the square matrix in the middle Muon (Jordan et al. 2024) ── */
static void orthogonal(double *X) {                                                // five Newton-Schulz steps
  static double *S, *Q, *Y; if (!S) { S = room(N * N); Q = room(N * N); Y = room(N * N); }
  double size = 0; for (int i = 0; i < N * N; i++) size += X[i] * X[i];
  for (int i = 0; i < N * N; i++) X[i] /= sqrt(size);
  for (int k = 0; k < 5; k++) {
    cblas_dgemm(CblasRowMajor, CblasNoTrans, CblasTrans, N, N, N, 1, X, N, X, N, 0, S, N);
    cblas_dgemm(CblasRowMajor, CblasNoTrans, CblasNoTrans, N, N, N, 2.0315, S, N, S, N, 0, Q, N);
    for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) Q[i * N + j] += (i == j ? 3.4445 : 0) - 4.7750 * S[i * N + j];
    cblas_dgemm(CblasRowMajor, CblasNoTrans, CblasNoTrans, N, N, N, 1, Q, N, X, N, 0, Y, N); memcpy(X, Y, N * N * sizeof(double));
  }
}
static void update(long before, const double *rate, const double *decay, double muon) {      // before: steps already taken. muon: its rate, 0 if it rests
  static double *X; if (!X) X = room(N * N);
  if (muon > 0) {
    for (int n = 0; n < N; n++) for (int j = 0; j < N; j++) X[n * N + j] = 0.81 * M[1][n * (N + 1) + j] + 0.19 * G[1][n * (N + 1) + j];
    orthogonal(X);
  }
  double k1 = 1 - pow(0.9, before + 1), k2 = 1 - pow(0.999, before + 1);
  for (int l = 0; l < L; l++) for (int n = 0; n < outs[l]; n++) for (int j = 0; j < ins[l]; j++) {
    size_t i = (size_t)n * ins[l] + j; double g = G[l][i], w = W[l][i] * (1 - decay[l]);
    double m = M[l][i] = 0.9 * M[l][i] + 0.1 * g, v = V[l][i] = 0.999 * V[l][i] + 0.001 * g * g;
    w -= muon > 0 && l == 1 && j < N ? muon * 16 * X[n * N + j] : rate[l] * (m / k1) / (sqrt(v / k2) + 1e-8);
    W[l][i] = w; AVG[l][i] += (w - AVG[l][i]) * 0.05;
  }
}

static void start(double *const *from) {
  for (int l = 0; l < L; l++) {
    size_t n = (size_t)outs[l] * ins[l], bytes = n * sizeof(double);
    memcpy(W[l], from[l], bytes); memcpy(AVG[l], from[l], bytes); memset(M[l], 0, bytes); memset(V[l], 0, bytes);
  }
}
static double decibels(double e) { return -10 * log10(e); }
static double wrong(const Image *of, int gw, int gh) {                             // the averaged network, asked at 16 batches of points
  double e = 0; for (int i = 0; i < 16; i++) { forward(AVG, gw, gh, i); e += error(look, of, gw, gh, i) / 16; } return e;
}

int main(int argc, char **argv) {
  must(argc == 2, "usage: mind <what mind.mjs wrote>"); FILE *f = fopen(argv[1], "rb"); must(f != NULL, "cannot open the input");
  double *given[2][L];
  for (int k = 0; k < 2; k++) for (int l = 0; l < L; l++) {
    size_t n = (size_t)outs[l] * ins[l]; given[k][l] = room(n); must(fread(given[k][l], sizeof(double), n, f) == n, "the input is too short");
  }
  Image *pictures[] = {&words, &universe};
  for (int k = 0; k < 2; k++) {
    Image *p = pictures[k]; size_t n = (size_t)p->w * p->h * 4; p->texels = malloc(n * sizeof(float));
    must(p->texels && fread(p->texels, sizeof(float), n, f) == n, "the input is too short");
  }
  fclose(f);
  for (int l = 0; l < L; l++) {
    size_t n = (size_t)outs[l] * ins[l]; W[l] = room(n); M[l] = room(n); V[l] = room(n); G[l] = room(n); AVG[l] = room(n);
    A[l] = room((size_t)MOST * ins[l]); Z[l] = room((size_t)MOST * outs[l]); D[l] = room((size_t)MOST * outs[l]);
  }

  // 300 steps on the rings, 32 × 16 points each, with Adam alone.
  const double even[L] = {1e-3, 1e-3, 1e-3, 1e-3}, none[L] = {0, 0, 0, 0}; start(given[0]);
  for (long i = 0; i < 300; i++) { forward(W, 32, 16, i); error(rings, NULL, 32, 16, i); backward(32 * 16); update(i, even, none, 0); }
  forward(W, 32, 16, 0); printf("rings %.6f\n", decibels(error(rings, NULL, 32, 16, 0)));

  // The film: 18 seconds at 60 steps a second. First the words, then, from second 13 of the act, the universe.
  int gw = 64, gh = 32; start(given[1]);
  for (long i = 0; i < 1080; i++) {
    double t = 2.5 + i / 60.0; int late = t >= 13;
    if (i == 630) printf("words %.6e\n", wrong(&words, gw, gh));
    if (t >= 16) { gw = 96; gh = 48; }
    double open = smooth(12.8, 16.8, t), calm = (1 - 0.95 * smooth(16.5, 20.5, t)) * (1 - 0.96 * smooth(12.8, 13, t) * (1 - smooth(13.75, 14.05, t)));
    double r = (1e-4 + 4e-4 * smooth(2.5, 4.5, t) + 1e-3 * smooth(8, 9.5, t) + 0.004 * smooth(12.5, 15.8, t)) * calm;
    double rate[L] = {r * (0.1 + 0.9 * open), r * (0.05 + 0.25 * smooth(8.5, 11, t) + 0.7 * open), r, r / 3};
    double decay[L] = {0, 0, 0.005 * (1 - smooth(12.5, 14.8, t)), 0};
    forward(W, gw, gh, i); error(look, late ? &universe : &words, gw, gh, i); backward(gw * gh);
    update(i, rate, decay, t < 13 ? 0 : 0.003 * smooth(12, 14, t) * calm);
  }
  printf("universe %.6e\n", wrong(&universe, gw, gh)); return 0;
}
