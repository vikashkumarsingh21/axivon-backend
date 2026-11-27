const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function run() {
  const startTime = Date.now();
  console.log('=== NEON POSTGRESQL CONNECTIVITY & HEALTH CHECK ===\n');

  try {
    const rawResult = await prisma.$queryRawUnsafe(
      'SELECT NOW() as current_time, version() as pg_version, current_database() as db_name, current_user as db_user;'
    );
    const latency = Date.now() - startTime;

    console.log('1. Connection Status: ✅ CONNECTED');
    console.log(`   Ping Latency:      ${latency}ms`);
    console.log(`   Database Name:     ${rawResult[0].db_name}`);
    console.log(`   Connected User:    ${rawResult[0].db_user}`);
    console.log(`   PostgreSQL Version: ${rawResult[0].pg_version.split(' ')[0]} ${rawResult[0].pg_version.split(' ')[1]}`);
    console.log(`   Server Timestamp:  ${rawResult[0].current_time}`);

    console.log('\n2. Schema & Model Counts:');
    const [
      users,
      roles,
      permissions,
      attendances,
      tasks,
      leads,
      conversations,
      messages,
      notifications,
      documents
    ] = await Promise.all([
      prisma.user.count(),
      prisma.role.count(),
      prisma.permission.count(),
      prisma.attendance.count(),
      prisma.task.count(),
      prisma.lead.count(),
      prisma.teamConversation.count(),
      prisma.teamMessage.count(),
      prisma.notification.count(),
      prisma.document.count()
    ]);

    console.log(`   - Users:              ${users}`);
    console.log(`   - Roles:              ${roles}`);
    console.log(`   - Permissions:        ${permissions}`);
    console.log(`   - Attendance Records: ${attendances}`);
    console.log(`   - Tasks:              ${tasks}`);
    console.log(`   - Leads (CRM):        ${leads}`);
    console.log(`   - Chat Conversations: ${conversations}`);
    console.log(`   - Chat Messages:      ${messages}`);
    console.log(`   - Notifications:      ${notifications}`);
    console.log(`   - Documents:          ${documents}`);

    console.log('\n3. Read/Write Transaction Verification:');
    const testLog = await prisma.auditLog.create({
      data: {
        action: 'system.health_check',
        resource: 'DatabaseVerification',
        details: { verifiedAt: new Date().toISOString(), status: 'SUCCESS' },
        ipAddress: '127.0.0.1',
        userAgent: 'AxivonProductionVerifier/1.0'
      }
    });
    console.log(`   - Write Verification: ✅ SUCCESS (Created AuditLog: ${testLog.id})`);

    await prisma.auditLog.delete({ where: { id: testLog.id } });
    console.log(`   - Delete Verification: ✅ SUCCESS (Cleaned temporary AuditLog)`);

    console.log('\n=== ALL DATABASE CHECKS PASSED WITH 100% HEALTH ===');
  } catch (err) {
    console.error('❌ Connection or Execution Failure:', err);
  } finally {
    await prisma.$disconnect();
  }
}

run();
