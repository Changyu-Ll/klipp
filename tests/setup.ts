import { config } from 'dotenv';

// 集成测试要连本地数据库，因此需要 .env。
// 单元测试不受影响 —— 没有 DATABASE_URL 时它们也不碰数据库。
config();
