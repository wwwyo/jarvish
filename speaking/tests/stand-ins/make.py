# Makes the stand-in BERT and voice: tiny ONNX models with the real ones' inputs, outputs and AIVMX metadata,
# for the engine's test (src/sbv2/mod.rs). Run with the onnx and numpy packages: python3 make.py tests/stand-ins
import base64, io, json, sys
import numpy as np
import onnx
from onnx import helper, TensorProto as T

out = sys.argv[1]
H = 1024
# BERT: output[n, H] = token id (as float16), the real file's names.
bert = helper.make_graph(
    [
        helper.make_node("Cast", ["input_ids"], ["f"], to=T.FLOAT16),
        helper.make_node("Transpose", ["f"], ["ft"], perm=[1, 0]),
        helper.make_node("Constant", [], ["reps"], value=helper.make_tensor("r", T.INT64, [2], [1, H])),
        helper.make_node("Tile", ["ft", "reps"], ["output"]),
    ],
    "bert",
    [helper.make_tensor_value_info("input_ids", T.INT64, [1, "n"]), helper.make_tensor_value_info("attention_mask", T.INT64, [1, "n"])],
    [helper.make_tensor_value_info("output", T.FLOAT16, ["n", H])],
)
onnx.save(helper.make_model(bert, opset_imports=[helper.make_opsetid("", 17)], ir_version=8), f"{out}/bert.onnx")

# Voice: output[1, 1, 512 * t] = the phoneme ids, scaled by length_scale, plus the style's first value and the
# mean of bert, so a test can see every input arrive.
ins = [
    ("x_tst", T.INT64, [1, "t"]), ("x_tst_lengths", T.INT64, [1]), ("sid", T.INT64, [1]),
    ("tones", T.INT64, [1, "t"]), ("language", T.INT64, [1, "t"]), ("bert", T.FLOAT, [1, H, "t"]),
    ("style_vec", T.FLOAT, [1, 256]), ("sdp_ratio", T.FLOAT, [1]), ("length_scale", T.FLOAT, [1]),
    ("noise_scale", T.FLOAT, [1]), ("noise_scale_w", T.FLOAT, [1]),
]
voice = helper.make_graph(
    [
        helper.make_node("Cast", ["x_tst"], ["x"], to=T.FLOAT),
        helper.make_node("Mul", ["x", "length_scale"], ["xs"]),
        helper.make_node("ReduceMean", ["bert"], ["bm"], keepdims=0),
        helper.make_node("Add", ["xs", "bm"], ["xb"]),
        helper.make_node("Constant", [], ["i0"], value=helper.make_tensor("i0", T.INT64, [1], [0])),
        helper.make_node("Constant", [], ["i1"], value=helper.make_tensor("i1", T.INT64, [1], [1])),
        helper.make_node("Slice", ["style_vec", "i0", "i1", "i1"], ["s0"]),
        helper.make_node("Add", ["xb", "s0"], ["y"]),
        helper.make_node("Constant", [], ["a"], value=helper.make_tensor("a", T.INT64, [1], [0])),
        helper.make_node("Unsqueeze", ["y", "a"], ["output"]),
    ],
    "voice",
    [helper.make_tensor_value_info(n, t, s) for n, t, s in ins],
    [helper.make_tensor_value_info("output", T.FLOAT, [1, 1, "t"])],
)
m = helper.make_model(voice, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)
styles = np.zeros((2, 256), dtype="<f4")
styles[0, 0] = 0.25
styles[1, 0] = 9.0
buf = io.BytesIO()
np.save(buf, styles)
for k, v in {
    "aivm_style_vectors": base64.b64encode(buf.getvalue()).decode(),
    "aivm_hyper_parameters": json.dumps({"data": {"sampling_rate": 22050}}),
    "aivm_manifest": json.dumps({"speakers": [{"local_id": 0, "styles": [{"local_id": 0, "name": "ノーマル"}]}]}),
}.items():
    p = m.metadata_props.add()
    p.key, p.value = k, v
onnx.save(m, f"{out}/voice.aivmx")
