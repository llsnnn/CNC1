#include "bo/stock.hpp"
#include "../src/host_timing.hpp"

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <stdexcept>
#include <utility>

namespace py = pybind11;
using namespace pybind11::literals;

namespace {

py::bytes record_bytes(std::span<const std::uint32_t> words) {
    std::vector<char> bytes;
    {
        py::gil_scoped_release release;
        bytes = bo::write_words(words);
    }
    return py::bytes(bytes.data(), bytes.size());
}

py::object timing_object(const bo::Delta& delta) {
    if (!delta.timing) return py::none();
    py::dict output;
    for (const auto& [key, duration] : delta.timing->durations()) output[py::str(key)] = duration;
    for (const auto& [key, count] : delta.timing->counts()) output[py::str(key)] = count;
    return output;
}

} // namespace

PYBIND11_MODULE(bo_native_hpc, module) {
    module.doc() = "BO CNC Studio 原生稀疏体素材料内核";
    module.def("capabilities", [] {
        std::string device;
        {
            py::gil_scoped_release release;
            device = bo::cuda_device_name();
        }
        auto capabilities = py::dict("backend"_a = "native-cpu", "schemaVersion"_a = 1,
                                     "cpu"_a = true, "cuda"_a = !device.empty(), "device"_a = device);
        if (device.empty()) capabilities["reason"] = "此构建或当前设备无法使用 CUDA 常驻后端";
        return capabilities;
    });
    py::class_<bo::Grid>(module, "Grid")
        .def(py::init([](std::array<std::uint32_t, 3> size, std::uint32_t side,
                         std::array<double, 3> origin, double step) {
            return bo::Grid{size, side, origin, step};
        }), py::arg("size"), py::arg("side"), py::arg("origin"), py::arg("step"))
        .def_readonly("size", &bo::Grid::size)
        .def_readonly("side", &bo::Grid::side)
        .def_readonly("origin", &bo::Grid::origin)
        .def_readonly("step", &bo::Grid::step);

    module.def("read_pose_grid", [](const py::bytes& packet) {
        const std::string buffer = packet;
        py::gil_scoped_release release;
        return bo::read_pose_grid(buffer);
    }, py::arg("packet"));

    using namespace bo::experiment;
    py::enum_<FixedShape>(module, "FixedShape")
        .value("flat", FixedShape::flat)
        .value("ball", FixedShape::ball)
        .value("bull", FixedShape::bull)
        .value("taper_ball", FixedShape::taper_ball);
    py::class_<FixedTool>(module, "FixedTool")
        .def(py::init([](FixedShape shape, double length, double radius, double corner_radius,
                        double tangent_height, double tangent_radius, double taper) {
            return FixedTool{shape, length, radius, corner_radius, tangent_height, tangent_radius, taper};
        }), py::arg("shape"), py::arg("length"), py::arg("radius"), py::arg("corner_radius") = 0.,
            py::arg("tangent_height") = 0., py::arg("tangent_radius") = 0., py::arg("taper") = 0.)
        .def_readonly("shape", &FixedTool::shape)
        .def_readonly("length", &FixedTool::length)
        .def_readonly("radius", &FixedTool::radius)
        .def_readonly("corner_radius", &FixedTool::corner_radius)
        .def_readonly("tangent_height", &FixedTool::tangent_height)
        .def_readonly("tangent_radius", &FixedTool::tangent_radius)
        .def_readonly("taper", &FixedTool::taper);
    py::class_<FixedSweep>(module, "FixedSweep")
        .def(py::init([](Point tip0, Point travel, Point axis, double begin, double end) {
            return FixedSweep{tip0, travel, axis, begin, end};
        }), py::arg("tip0"), py::arg("travel"), py::arg("axis"), py::arg("begin") = 0., py::arg("end") = 1.)
        .def_readonly("tip0", &FixedSweep::tip0)
        .def_readonly("travel", &FixedSweep::travel)
        .def_readonly("axis", &FixedSweep::axis)
        .def_readonly("begin", &FixedSweep::begin)
        .def_readonly("end", &FixedSweep::end);
    py::enum_<Dmu75Mode>(module, "Dmu75Mode")
        .value("machine_linear", Dmu75Mode::machine_linear)
        .value("part_axis_linear", Dmu75Mode::part_axis_linear)
        .value("part_tool_vector", Dmu75Mode::part_tool_vector);
    py::class_<Dmu75Sweep>(module, "Dmu75Sweep")
        .def(py::init([](Point tip0, Point tip1, double a0, double a1, double c0, double c1,
                        double stock_height, double duration, double motion_seconds, double begin, double end, Dmu75Mode mode) {
            return Dmu75Sweep{tip0, tip1, a0, a1, c0, c1, stock_height, duration, motion_seconds, begin, end, mode};
        }), py::arg("tip0"), py::arg("tip1"), py::arg("a0"), py::arg("a1"), py::arg("c0"), py::arg("c1"),
            py::arg("stock_height"), py::arg("duration"), py::arg("motion_seconds"), py::arg("begin"), py::arg("end"),
            py::arg("mode") = Dmu75Mode::machine_linear)
        .def_readonly("tip0", &Dmu75Sweep::tip0)
        .def_readonly("tip1", &Dmu75Sweep::tip1)
        .def_readonly("a0", &Dmu75Sweep::a0)
        .def_readonly("a1", &Dmu75Sweep::a1)
        .def_readonly("c0", &Dmu75Sweep::c0)
        .def_readonly("c1", &Dmu75Sweep::c1)
        .def_readonly("stock_height", &Dmu75Sweep::stock_height)
        .def_readonly("duration", &Dmu75Sweep::duration)
        .def_readonly("motion_seconds", &Dmu75Sweep::motion_seconds)
        .def_readonly("begin", &Dmu75Sweep::begin)
        .def_readonly("end", &Dmu75Sweep::end)
        .def_readonly("mode", &Dmu75Sweep::mode);
    py::class_<SweepBudget>(module, "SweepBudget")
        .def(py::init([](std::size_t nodes, unsigned depth, double min_width) {
            return SweepBudget{nodes, depth, min_width};
        }), py::arg("nodes") = SweepBudget{}.nodes, py::arg("depth") = SweepBudget{}.depth,
            py::arg("min_width") = SweepBudget{}.min_width)
        .def_readonly("nodes", &SweepBudget::nodes)
        .def_readonly("depth", &SweepBudget::depth)
        .def_readonly("min_width", &SweepBudget::min_width);

    py::class_<bo::Delta>(module, "Delta")
        .def_readonly("version", &bo::Delta::version)
        .def_readonly("removed", &bo::Delta::removed)
        .def_property_readonly("records", [](const bo::Delta& delta) {
            return record_bytes(*delta.records);
        })
        .def_property_readonly("dirty", [](const bo::Delta& delta) {
            return py::cast(*delta.dirty);
        })
        .def_property_readonly("timing", &timing_object)
        .def("profiled_records", [](const bo::Delta& delta) {
            double pack_ms = 0;
            bo::detail::HostSpan pack(delta.timing ? &pack_ms : nullptr);
            auto records = record_bytes(*delta.records);
            pack.finish();
            auto timing = timing_object(delta);
            if (delta.timing) timing.cast<py::dict>()["recordPackHostMs"] = pack_ms;
            return py::make_tuple(std::move(records), std::move(timing));
        });

    py::class_<bo::Snapshot>(module, "Snapshot")
        .def(py::init([](bo::Grid grid, std::string base_signature, std::uint64_t version,
                         std::uint64_t remaining, const py::bytes& removed) {
            const std::string buffer = removed;
            py::gil_scoped_release release;
            return bo::Snapshot{grid, std::move(base_signature), version, remaining, bo::read_words(buffer)};
        }), py::arg("grid"), py::arg("base_signature"), py::arg("version"),
            py::arg("remaining"), py::arg("removed"))
        .def_readonly("grid", &bo::Snapshot::grid)
        .def_readonly("base_signature", &bo::Snapshot::base_signature)
        .def_readonly("version", &bo::Snapshot::version)
        .def_readonly("remaining", &bo::Snapshot::remaining)
        .def_property_readonly("removed", [](const bo::Snapshot& snapshot) {
            return record_bytes(snapshot.removed);
        });

    py::class_<bo::Stock>(module, "Stock")
        .def(py::init([](bo::Grid grid, const py::bytes& initial, const std::string& backend, bool timings) {
            if (backend != "native-cpu" && backend != "native-cuda" && backend != "native-cuda-block") {
                throw std::invalid_argument("unsupported native stock backend");
            }
            const auto selected = backend == "native-cuda-block" ? bo::Backend::cuda_block
                : backend == "native-cuda" ? bo::Backend::cuda : bo::Backend::cpu;
            // 在释放 GIL 前独立拥有输入，核心读取期间不依赖 Python 对象的缓冲。
            const std::string buffer = initial;
            py::gil_scoped_release release;
            const auto words = bo::read_words(buffer);
            return std::make_unique<bo::Stock>(grid, words, selected, timings);
        }), py::arg("grid"), py::arg("initial"), py::arg("backend") = "native-cpu", py::arg("timings") = false)
        .def_property_readonly("version", &bo::Stock::version)
        .def_property_readonly("remaining", &bo::Stock::remaining)
        .def_property_readonly("base_signature", &bo::Stock::base_signature)
        .def("solid_at", &bo::Stock::solid_at, py::arg("index"), py::arg("expected_version"),
             py::call_guard<py::gil_scoped_release>())
        .def("prepare", [](bo::Stock& stock, const py::bytes& packet, std::uint64_t expected_version) {
            const std::string buffer = packet;
            py::gil_scoped_release release;
            return stock.prepare(buffer, expected_version);
        }, py::arg("packet"), py::arg("expected_version"))
        .def("prepare_fixed", &bo::Stock::prepare_fixed, py::arg("motion"), py::arg("tool"),
             py::arg("budget"), py::arg("expected_version"), py::call_guard<py::gil_scoped_release>())
        .def("prepare_dmu75", &bo::Stock::prepare_dmu75, py::arg("motion"), py::arg("tool"),
             py::arg("budget"), py::arg("expected_version"), py::call_guard<py::gil_scoped_release>())
        .def("commit", &bo::Stock::commit, py::arg("transaction"), py::arg("expected_version"),
             py::call_guard<py::gil_scoped_release>())
        .def("discard", &bo::Stock::discard, py::arg("transaction"), py::call_guard<py::gil_scoped_release>())
        .def("snapshot", &bo::Stock::snapshot, py::call_guard<py::gil_scoped_release>())
        .def("restore", &bo::Stock::restore, py::arg("snapshot"), py::arg("expected_version"),
             py::call_guard<py::gil_scoped_release>());
}
