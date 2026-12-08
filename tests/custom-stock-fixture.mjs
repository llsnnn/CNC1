import { BoxGeometry, ExtrudeGeometry, Group, Mesh, Shape } from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

export function customStockFixture(binary = false) {
  const shape = new Shape();
  shape.moveTo(12, 20);
  for (const [x, y] of [[32, 20], [32, 28], [20, 28], [20, 40], [12, 40], [12, 20]]) shape.lineTo(x, y);
  const geometry = new ExtrudeGeometry(shape, { depth: 6, bevelEnabled: false, steps: 1 });
  geometry.translate(0, 0, 10);
  const mesh = new Mesh(geometry);
  const stl = new STLExporter().parse(mesh, { binary });
  geometry.dispose();
  mesh.material.dispose();
  return binary ? stl.buffer : new TextEncoder().encode(stl).buffer;
}

export function cavityStockFixture(reverseInner) {
  const group = new Group();
  for (const [index, sizes] of [[20, 20, 12], [10, 10, 6]].entries()) {
    const geometry = new BoxGeometry(...sizes);
    if (index === 1 && reverseInner) {
      for (let i = 0; i < geometry.index.count; i += 3) {
        const b = geometry.index.getX(i + 1);
        geometry.index.setX(i + 1, geometry.index.getX(i + 2));
        geometry.index.setX(i + 2, b);
      }
    }
    group.add(new Mesh(geometry));
  }
  const result = new STLExporter().parse(group, { binary: true });
  for (const child of group.children) { child.geometry.dispose(); child.material.dispose(); }
  return result.buffer;
}
