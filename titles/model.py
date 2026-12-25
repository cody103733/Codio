"""Writes model.bin, the search model as the apps use it, from all-MiniLM-L6-v2 (Apache 2.0) in ONNX form.

    python3 titles/model.py <folder with model.onnx and vocab.txt> <model.bin>

The weights become whole bytes with one scale per row (core/src/encoder.rs reads them). Needs numpy and onnx.
"""
import struct
import sys

import numpy as np
import onnx
from onnx import numpy_helper

src, out = sys.argv[1:3]
g = onnx.load(src + '/model.onnx').graph
named = {t.name: numpy_helper.to_array(t) for t in g.initializer}
# Matrices of the dense layers lost their names in the export: found through the bias that is added to their result.
used = {}
made = {o: n for n in g.node for o in n.output}
for n in g.node:
    if n.op_type != 'Add':
        continue
    bias = next((i for i in n.input if i in named and i.endswith('.bias')), None)
    mul = next((made[i] for i in n.input if i in made and made[i].op_type == 'MatMul'), None)
    if bias and mul:
        w = next((i for i in mul.input if i in named), None)
        if w:
            used[bias] = named[w].T


def get(name):
    for k, v in named.items():
        if k == name or k.endswith('.' + name):
            return v
    raise KeyError(name)


def dense(name):
    bias = next(k for k in used if k == name + '.bias' or k.endswith('.' + name + '.bias'))
    return used[bias], named[bias]


def table(w):
    scale = np.abs(w).max(1) / 127
    scale[scale == 0] = 1
    q = np.round(w / scale[:, None]).astype(np.int8)
    return struct.pack('<II', *w.shape) + scale.astype('<f4').tobytes() + q.tobytes()


floats = lambda v: v.astype('<f4').tobytes()
vocab = open(src + '/vocab.txt', encoding='utf-8').read().rstrip('\n').encode()
words = get('embeddings.word_embeddings.weight')
layers = 6
b = b'CODIOM01' + struct.pack('<IIII', words.shape[1], 12, layers, len(vocab)) + vocab
b += table(words) + table(get('embeddings.position_embeddings.weight')[:32]) + floats(get('embeddings.token_type_embeddings.weight')[0])
b += floats(get('embeddings.LayerNorm.weight')) + floats(get('embeddings.LayerNorm.bias'))
for i in range(layers):
    p = f'encoder.layer.{i}.'
    for d in ('attention.self.query', 'attention.self.key', 'attention.self.value', 'attention.output.dense', 'intermediate.dense', 'output.dense'):
        w, bias = dense(p + d)
        b += table(w) + floats(bias)
    for n in ('attention.output.LayerNorm', 'output.LayerNorm'):
        b += floats(get(p + n + '.weight')) + floats(get(p + n + '.bias'))
open(out, 'wb').write(b)
print(len(b), 'bytes')
