import { existsSync } from 'node:fs';
import { CallGraph } from '@luoshu/core';
import { GraphStore, projectPaths } from '@luoshu/store';

/** 加载项目图谱 */
export function loadGraph(projectRoot: string, indexName = 'default'): CallGraph {
  const { graphFile } = projectPaths(projectRoot, indexName);
  if (!existsSync(graphFile)) {
    throw new Error(`未找到图谱: ${graphFile}\n请先运行: luoshu index ${projectRoot}`);
  }
  const store = new GraphStore(graphFile);
  return new CallGraph(store.load());
}
