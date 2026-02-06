/**
 * MQL5 Error Database Module
 * 本地SQLite数据库,存储和查询MQL5编译错误案例
 * 简化版本：使用内存存储，不依赖better-sqlite3
 */

import { homedir } from 'os';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';

// 错误记录接口
export interface ErrorRecord {
  id?: number;
  error_code: string;           // 错误代码 (如 "E512", "E308")
  error_message: string;         // 完整错误消息
  file_path?: string;            // 发生错误的文件路径 (可选,隐私考虑)
  solution?: string;             // 解决方案描述
  related_docs?: string;         // 相关文档链接(JSON数组)
  occurrence_count: number;      // 出现次数
  first_seen: string;            // 首次遇到时间 (ISO 8601)
  last_seen: string;             // 最后遇到时间 (ISO 8601)
}

// 搜索结果接口
export interface ErrorSearchResult extends ErrorRecord {
  relevance_score?: number;      // 相似度分数 (0-1)
}

class ErrorDatabase {
  private errors: ErrorRecord[] = [];
  private nextId: number = 1;
  private dbPath: string;
  private initialized: boolean = false;

  constructor() {
    // 数据库存放在用户主目录,避免多项目冲突
    const configDir = join(homedir(), '.mql5-help-mcp');
    if (!existsSync(configDir)) {
      mkdirSync(configDir, { recursive: true });
    }
    this.dbPath = join(configDir, 'mql5_errors.json');
  }

  /**
   * 初始化数据库连接
   */
  private initDb(): void {
    if (this.initialized) return;

    // 尝试从文件加载已有数据
    try {
      if (existsSync(this.dbPath)) {
        const data = readFileSync(this.dbPath, 'utf-8');
        const parsed = JSON.parse(data) as ErrorRecord[];
        this.errors = parsed;
        // 更新nextId
        const maxId = parsed.reduce((max, record) => Math.max(max, record.id || 0), 0);
        this.nextId = maxId + 1;
      }
    } catch (err) {
      console.error(`Failed to load error database: ${err}`);
      this.errors = [];
    }
    this.initialized = true;
  }

  /**
   * 保存数据到文件
   */
  private saveDb(): void {
    try {
      writeFileSync(this.dbPath, JSON.stringify(this.errors, null, 2), 'utf-8');
    } catch (err) {
      console.error(`Failed to save error database: ${err}`);
    }
  }

  /**
   * 添加或更新错误记录
   */
  addError(record: Omit<ErrorRecord, 'id' | 'occurrence_count' | 'first_seen' | 'last_seen'>): ErrorRecord {
    this.initDb();
    const now = new Date().toISOString();

    // 尝试查找现有记录
    const existingIndex = this.errors.findIndex(
      e => e.error_code === record.error_code && e.error_message === record.error_message
    );

    if (existingIndex !== -1) {
      // 更新现有记录:增加计数,更新时间和解决方案
      const existing = this.errors[existingIndex];
      this.errors[existingIndex] = {
        ...existing,
        occurrence_count: existing.occurrence_count + 1,
        last_seen: now,
        solution: record.solution || existing.solution,
        file_path: record.file_path || existing.file_path,
        related_docs: record.related_docs || existing.related_docs
      };
      this.saveDb();
      return this.errors[existingIndex];
    } else {
      // 插入新记录
      const newRecord: ErrorRecord = {
        ...record,
        id: this.nextId++,
        occurrence_count: 1,
        first_seen: now,
        last_seen: now
      };
      this.errors.push(newRecord);
      this.saveDb();
      return newRecord;
    }
  }

  /**
   * 精确查询错误记录
   */
  searchError(errorCode: string, errorMessage?: string): ErrorSearchResult[] {
    this.initDb();

    let filtered = this.errors.filter(e => e.error_code === errorCode);

    if (errorMessage) {
      filtered = filtered.filter(e => e.error_message.includes(errorMessage));
    }

    // 按出现次数和时间排序
    return filtered
      .sort((a, b) => {
        if (b.occurrence_count !== a.occurrence_count) {
          return b.occurrence_count - a.occurrence_count;
        }
        return b.last_seen.localeCompare(a.last_seen);
      })
      .slice(0, 10) as ErrorSearchResult[];
  }

  /**
   * 模糊搜索相似错误(基于关键词)
   */
  searchSimilarErrors(keywords: string): ErrorSearchResult[] {
    this.initDb();

    // 分词并构建查询
    const terms = keywords.toLowerCase().split(/\s+/).filter(t => t.length > 2);
    if (terms.length === 0) return [];

    const results = this.errors.map(record => {
      const matchCount = terms.filter(term =>
        record.error_message.toLowerCase().includes(term) ||
        (record.solution && record.solution.toLowerCase().includes(term))
      ).length;
      return {
        ...record,
        relevance_score: matchCount / terms.length
      };
    }).filter(r => r.relevance_score! > 0);

    // 排序并返回前10个
    return results
      .sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0))
      .slice(0, 10);
  }

  /**
   * 获取高频错误TOP N
   */
  listCommonErrors(limit: number = 10): ErrorRecord[] {
    this.initDb();
    return this.errors
      .sort((a, b) => {
        if (b.occurrence_count !== a.occurrence_count) {
          return b.occurrence_count - a.occurrence_count;
        }
        return b.last_seen.localeCompare(a.last_seen);
      })
      .slice(0, limit);
  }

  /**
   * 导出错误数据库(JSON格式,可选脱敏)
   */
  exportErrors(anonymize: boolean = false): string {
    this.initDb();
    let result = this.errors;

    if (anonymize) {
      // 移除敏感的文件路径信息
      result = result.map(err => {
        const { file_path, ...rest } = err;
        return rest;
      });
    }

    return JSON.stringify(result, null, 2);
  }

  /**
   * 导入错误数据库(JSON格式)
   */
  importErrors(jsonData: string): { imported: number; updated: number; errors: number } {
    this.initDb();
    let imported = 0;
    let updated = 0;
    let errors = 0;

    try {
      const records = JSON.parse(jsonData) as ErrorRecord[];

      for (const record of records) {
        try {
          const existingIndex = this.errors.findIndex(
            e => e.error_code === record.error_code && e.error_message === record.error_message
          );

          if (existingIndex !== -1) {
            // 更新现有记录(保留更大的计数)
            const existing = this.errors[existingIndex];
            this.errors[existingIndex] = {
              ...existing,
              occurrence_count: Math.max(existing.occurrence_count, record.occurrence_count),
              solution: record.solution || existing.solution,
              related_docs: record.related_docs || existing.related_docs,
              last_seen: existing.last_seen > record.last_seen ? existing.last_seen : record.last_seen
            };
            updated++;
          } else {
            // 插入新记录
            this.errors.push({
              ...record,
              id: this.nextId++
            });
            imported++;
          }
        } catch (err) {
          errors++;
          console.error(`Failed to import record: ${err}`);
        }
      }
      this.saveDb();
    } catch (err) {
      throw new Error(`Failed to parse JSON: ${err}`);
    }

    return { imported, updated, errors };
  }

  /**
   * 获取数据库统计信息
   */
  getStats(): { totalErrors: number; totalOccurrences: number; dbPath: string } {
    this.initDb();
    const totalOccurrences = this.errors.reduce((sum, e) => sum + e.occurrence_count, 0);

    return {
      totalErrors: this.errors.length,
      totalOccurrences,
      dbPath: this.dbPath
    };
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    this.initialized = false;
    // 不需要做什么，数据已经保存到文件
  }
}

// 单例实例
let dbInstance: ErrorDatabase | null = null;

export function getErrorDb(): ErrorDatabase {
  if (!dbInstance) {
    dbInstance = new ErrorDatabase();
  }
  return dbInstance;
}

export function closeErrorDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}