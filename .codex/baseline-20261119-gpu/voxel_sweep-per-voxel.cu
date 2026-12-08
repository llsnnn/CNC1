// 每个 CUDA 线程检验一个候选体素。块内只返回去料位标记，原始占用仍由场景管理。
extern "C" __global__ void cut_voxel_masks(
    const double *samples, const int *bounds, double ox, double oy, double oz,
    double step, int size, int first_x, int first_y, int first_z,
    int chunks_x, int chunks_y, unsigned int *masks) {
  const double *pose = samples + blockIdx.x * 20;
  const int *box = bounds + blockIdx.x * 6;
  const int width = box[3] - box[0] + 1;
  const int length = box[4] - box[1] + 1;
  const int depth = box[5] - box[2] + 1;
  const int total = width * length * depth;
  const int words = size * size * size / 32;
  const int shape = static_cast<int>(pose[6]);
  const double ball_radius = pose[8], corner_radius = pose[9];
  const double cutting_length = pose[11], padding = pose[13];

  for (int offset = blockIdx.y * blockDim.x + threadIdx.x;
      offset < total; offset += gridDim.y * blockDim.x) {
    const int x = box[0] + offset % width;
    const int y = box[1] + offset / width % length;
    const int z = box[2] + offset / (width * length);
    const double dx = ox + (x + .5) * step - pose[0];
    const double dy = oy + (y + .5) * step - pose[1];
    const double dz = oz + (z + .5) * step - pose[2];
    const double axial = dx * pose[3] + dy * pose[4] + dz * pose[5];
    if ((shape == 1 && axial <= ball_radius) || (shape == 3 && axial <= pose[18])) {
      const double sx = dx - pose[3] * ball_radius;
      const double sy = dy - pose[4] * ball_radius;
      const double sz = dz - pose[5] * ball_radius;
      if (sx * sx + sy * sy + sz * sz > pose[15]) continue;
    } else {
      if (axial < -padding || axial > cutting_length + padding) continue;
      const double radial_squared = dx * dx + dy * dy + dz * dz - axial * axial;
      double limit = shape == 1 ? pose[15] : pose[14];
      if (shape == 2 && axial < corner_radius) {
        const double distance = corner_radius - axial;
        const double radius = pose[17] + sqrt(fmax(0.0, pose[16] - distance * distance));
        limit = radius * radius;
      } else if (shape == 3) {
        const double radius = pose[19] + pose[10] * (axial - pose[18]) + padding;
        limit = radius * radius;
      }
      if (radial_squared > limit) continue;
    }

    const int chunk = ((z / size - first_z) * chunks_y + y / size - first_y) * chunks_x + x / size - first_x;
    const int local = ((z % size) * size + y % size) * size + x % size;
    atomicOr(masks + chunk * words + local / 32, 1u << (local % 32));
  }
}
