import { checkToolchain, resolveClang } from '@luoshu/clang';

export async function runToolchain(): Promise<number> {
  const clang = resolveClang();
  const r = await checkToolchain(clang);
  process.stdout.write(r.ok ? `[ok] ${r.detail}\n` : `[fail] ${r.detail}\n`);
  process.stdout.write(`提示: 可通过 LUOSHU_CLANG 环境变量指定 clang 路径\n`);
  return r.ok ? 0 : 1;
}
