import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  applyTextureSettingsToThreeTexture,
  computeTargetDimensions,
  invertNormalGreenChannel,
  resolveThreeTextureParams,
} from './textureApply.js';
import { estimateTextureGpuBytes } from '../importers/texture.js';
import {
  CommandManager,
  ImportAssetsCommand,
  UpdateAssetImportSettingsCommand,
} from '../commands.js';
import { WorldState } from '../state.js';

test('IMP-T2-GPU: resolveThreeTextureParams maps usage, wrap, filter/mipmap consistency, and anisotropy clamp', () => {
  const albedo = resolveThreeTextureParams({
    usage: 'Albedo',
    importSettings: {
      usage: 'Albedo',
      wrap: 'mirror',
      filter: 'nearest',
      generateMipmaps: true,
      anisotropy: 16,
      flipY: false,
      premultiplyAlpha: true,
      alphaIsTransparency: true,
      flipGreen: true,
    },
  }, 8);
  assert.equal(albedo.colorSpace, THREE.SRGBColorSpace);
  assert.equal(albedo.wrapS, THREE.MirroredRepeatWrapping);
  assert.equal(albedo.wrapT, THREE.MirroredRepeatWrapping);
  assert.equal(albedo.magFilter, THREE.NearestFilter);
  assert.equal(albedo.minFilter, THREE.NearestMipmapNearestFilter);
  assert.equal(albedo.anisotropy, 8);
  assert.equal(albedo.flipY, false);
  assert.equal(albedo.premultiplyAlpha, true);
  assert.equal(albedo.alphaIsTransparency, true);
  assert.equal(albedo.flipGreen, false);

  const normalNoMip = resolveThreeTextureParams({
    usage: 'Normal',
    importSettings: {
      usage: 'Normal',
      wrap: 'clamp',
      filter: 'linear',
      generateMipmaps: false,
      anisotropy: 4,
      flipGreen: true,
    },
  }, 16);
  assert.equal(normalNoMip.colorSpace, THREE.NoColorSpace);
  assert.equal(normalNoMip.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(normalNoMip.magFilter, THREE.LinearFilter);
  assert.equal(normalNoMip.minFilter, THREE.LinearFilter);
  assert.equal(normalNoMip.generateMipmaps, false);
  assert.equal(normalNoMip.flipGreen, true);
});

test('IMP-T2-GPU: applyTextureSettingsToThreeTexture mutates THREE.Texture GPU state and bumps version', () => {
  const tex = new THREE.Texture();
  const prevVersion = tex.version;
  applyTextureSettingsToThreeTexture(tex, {
    usage: 'Roughness',
    importSettings: {
      usage: 'Roughness',
      wrap: 'clamp',
      filter: 'nearest',
      generateMipmaps: false,
      anisotropy: 12,
      flipY: false,
      premultiplyAlpha: true,
    },
  }, { maxAnisotropy: 4 });
  assert.equal(tex.colorSpace, THREE.NoColorSpace);
  assert.equal(tex.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(tex.wrapT, THREE.ClampToEdgeWrapping);
  assert.equal(tex.magFilter, THREE.NearestFilter);
  assert.equal(tex.minFilter, THREE.NearestFilter);
  assert.equal(tex.generateMipmaps, false);
  assert.equal(tex.anisotropy, 4);
  assert.equal(tex.flipY, false);
  assert.equal(tex.premultiplyAlpha, true);
  assert.ok(tex.version > prevVersion);
  tex.dispose();
});

test('IMP-T2-GPU: invertNormalGreenChannel flips G channel only and computeTargetDimensions enforces maxSize', () => {
  const pixels = new Uint8ClampedArray([128, 200, 255, 255, 64, 30, 240, 128]);
  invertNormalGreenChannel(pixels);
  assert.deepEqual([...pixels], [128, 55, 255, 255, 64, 225, 240, 128]);

  assert.deepEqual(computeTargetDimensions(4096, 2048, 1024), {
    width: 1024,
    height: 512,
    downscaled: true,
  });
  assert.deepEqual(computeTargetDimensions(512, 256, 2048), {
    width: 512,
    height: 256,
    downscaled: false,
  });
  assert.equal(estimateTextureGpuBytes({ width: 512, height: 512, generateMipmaps: false }), 1048576);
  assert.equal(estimateTextureGpuBytes({ width: 512, height: 512, generateMipmaps: true }), 1398101);
});

test('IMP-T2-GPU: UpdateAssetImportSettingsCommand persists texture options, recalculates GPU size, and undoes/redoes', () => {
  const world = new WorldState();
  const cm = new CommandManager(world);
  cm.execute(new ImportAssetsCommand({
    assets: [{
      assetId: 'asset_tex_gpu',
      name: 'dirt_normal',
      path: 'asset://sha256/' + 'b'.repeat(64),
      type: 'texture',
      hash: 'b'.repeat(64),
      usage: 'Normal',
      importSettings: { usage: 'Normal', maxSize: 4096, generateMipmaps: true, flipGreen: false },
      importMetadata: { sourceWidth: 2048, sourceHeight: 1024, dimensions: [2048, 1024], colorSpace: 'linear' },
    }],
  }));

  cm.execute(new UpdateAssetImportSettingsCommand({
    assetId: 'asset_tex_gpu',
    usage: 'Normal',
    settings: { maxSize: 512, generateMipmaps: false, flipGreen: true, wrap: 'clamp', filter: 'nearest', anisotropy: 2 },
  }));
  const updated = world.getAsset('asset_tex_gpu');
  assert.deepEqual(updated.importMetadata.dimensions, [512, 256]);
  assert.equal(updated.importMetadata.estimatedGpuBytes, 512 * 256 * 4);
  assert.equal(updated.importSettings.flipGreen, true);
  assert.equal(updated.importSettings.wrap, 'clamp');

  cm.undo();
  const undone = world.getAsset('asset_tex_gpu');
  assert.deepEqual(undone.importMetadata.dimensions, [2048, 1024]);
  assert.equal(undone.importSettings.flipGreen, false);

  cm.redo();
  const redone = world.getAsset('asset_tex_gpu');
  assert.deepEqual(redone.importMetadata.dimensions, [512, 256]);
  assert.equal(redone.importSettings.flipGreen, true);
});
