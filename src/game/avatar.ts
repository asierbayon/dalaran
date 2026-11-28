import { BoxGeometry, CapsuleGeometry, Group, Mesh, MeshLambertMaterial } from 'three';

export const createAvatar = (): Group => {
  const group = new Group();
  const body = new Mesh(
    new CapsuleGeometry(0.32, 1.05, 4, 12),
    new MeshLambertMaterial({ color: 0x6d59b5 }),
  );
  body.rotation.x = Math.PI / 2;
  body.position.z = 0.85;
  group.add(body);
  const tabard = new Mesh(
    new BoxGeometry(0.16, 0.46, 0.62),
    new MeshLambertMaterial({ color: 0xd4b15a }),
  );
  tabard.position.set(0.28, 0, 1.05);
  group.add(tabard);
  return group;
};
