/*
 * libcodioand.so: stands between libVLC and Android's libmediandk.so.
 *
 * VLC's video decoder (modules/codec/omxil/mediacodec.c, OutThread) lets go of its lock and then waits for output
 * without a time limit. When a jump or a stop flushes the decoder in between, nothing ever comes: the thread waits for
 * good, and so does everybody who waits for the thread. Here that wait has an end: after a flush there is nothing to wait
 * for until new input has been queued, and VLC takes "try again" as the end of its wait then.
 *
 * libvlc.so opens this library instead of libmediandk.so (apply.sh changes the name in it, it is just as long). All
 * other functions are found in libmediandk.so itself, which this library depends on.
 */
typedef __SIZE_TYPE__ size_t;
typedef __INTPTR_TYPE__ ssize_t;
typedef long long int64;
typedef struct AMediaCodec AMediaCodec;
typedef struct { int offset, size; int64 time; unsigned flags; } Info;

extern void *dlopen(const char *, int);
extern void *dlsym(void *, const char *);

#define TRY_AGAIN (-1)
#define STEP 100000 /* microseconds */
#define MOST 32

/* The decoders that were flushed and got nothing new since. */
static AMediaCodec *flushed[MOST];

static ssize_t (*dequeue)(AMediaCodec *, Info *, int64);
static int (*flush)(AMediaCodec *);
static int (*queue)(AMediaCodec *, size_t, long, size_t, unsigned long long, unsigned);
static int (*delete)(AMediaCodec *);
static int (*log)(int, const char *, const char *);

__attribute__((constructor)) static void init(void) {
    void *real = dlopen("libmediandk.so", 2);
    if (!real) return;
    dequeue = dlsym(real, "AMediaCodec_dequeueOutputBuffer");
    flush = dlsym(real, "AMediaCodec_flush");
    queue = dlsym(real, "AMediaCodec_queueInputBuffer");
    delete = dlsym(real, "AMediaCodec_delete");
    void *l = dlopen("liblog.so", 2);
    if (l) log = dlsym(l, "__android_log_write");
}

static int empty(AMediaCodec *c) {
    for (int i = 0; i < MOST; i++) if (__atomic_load_n(&flushed[i], __ATOMIC_SEQ_CST) == c) return 1;
    return 0;
}

static void filled(AMediaCodec *c) {
    for (int i = 0; i < MOST; i++) {
        AMediaCodec *was = c;
        __atomic_compare_exchange_n(&flushed[i], &was, 0, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
    }
}

__attribute__((visibility("default"))) int AMediaCodec_flush(AMediaCodec *c) {
    int r = flush(c);
    for (int i = 0; i < MOST && !empty(c); i++) {
        AMediaCodec *none = 0;
        if (__atomic_compare_exchange_n(&flushed[i], &none, c, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST)) break;
    }
    return r;
}

/* off_t has 32 bits in a 32-bit libmediandk.so, like long. */
__attribute__((visibility("default"))) int AMediaCodec_queueInputBuffer(AMediaCodec *c, size_t i, long offset, size_t size,
                                                                       unsigned long long time, unsigned flags) {
    filled(c);
    return queue(c, i, offset, size, time, flags);
}

__attribute__((visibility("default"))) int AMediaCodec_delete(AMediaCodec *c) {
    filled(c);
    return delete(c);
}

__attribute__((visibility("default"))) ssize_t AMediaCodec_dequeueOutputBuffer(AMediaCodec *c, Info *info, int64 timeout) {
    if (timeout >= 0) return dequeue(c, info, timeout);
    for (;;) {
        ssize_t r = dequeue(c, info, STEP);
        if (r != TRY_AGAIN) return r;
        if (empty(c)) {
            if (log) log(5, "CodioVlc", "the decoder was flushed just before waiting for it: going on");
            return r;
        }
    }
}
