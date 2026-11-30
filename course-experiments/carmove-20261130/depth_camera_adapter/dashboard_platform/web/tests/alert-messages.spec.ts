import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page, confidence=.9, delayed=false) {
  let read=false, polls=0, reads=0;
  const pending=confidence<.6;
  const item={id:'c'.repeat(32),detected_at:'20261129_150000_000001',label:'head',confidence,
    bbox:[10,20,80,120],image_url:'/api/alerts/'+ 'c'.repeat(32)+'/image',
    notification_kind:pending?'pending':'auto_registered',message_state:pending?'pending':'auto',
    message_at:'2026-11-29T07:00:00+00:00',review_mode:pending?null:'auto'};
  await page.addInitScript(()=>localStorage.setItem('dashboard_token','messages-test'));
  await page.routeWebSocket(/\/ws\//,()=>{});
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/system/status')return route.fulfill({json:{agent_online:true,board_online:true,model_status:{running:false}}});
    if(path==='/api/alerts/inbox')return route.fulfill({json:pending?[item]:[]});
    if(path==='/api/alerts/summary')return route.fulfill({json:{pending:pending?1:0,registered:pending?0:1,today_registered:pending?0:1,auto_registered:pending?0:1,manual_confirmed:0}});
    if(path==='/api/alerts/messages'){
      polls++;
      const show=!delayed||polls>1;
      return route.fulfill({json:{items:show?[{...item,read}]:[],total:show?1:0,unread:show&&!read?1:0}});
    }
    if(path==='/api/alerts/messages/read'){
      reads++;read=true;
      return route.fulfill({json:{items:[{...item,read:true}],total:1,unread:0}});
    }
    if(path==='/api/alerts/dashboard')return route.fulfill({json:{period:'today',start:'2026-11-29',end:'2026-11-29',threshold:.6,
      device_name:'jetson-nano',summary:{pending:pending?1:0,registered:pending?0:1,auto_registered:pending?0:1,manual_confirmed:0},
      trend:[],trend_unit:'hour',items:pending?[]:[item],total:pending?0:1,page:1,page_size:10,updated_at:'2026-11-29T07:00:00+00:00'}});
    if(path.endsWith('/image'))return route.fulfill({status:404,body:'synthetic test has no photo'});
    if(path==='/api/maps')return route.fulfill({json:{items:[]}});
    return route.fulfill({json:{}});
  });
  await page.goto('/#live');
  return {reads:()=>reads};
}

test('automatic alerts enter the message inbox with an unread badge and no review actions',async({page},info)=>{
  const state=await setup(page);
  const bell=page.getByRole('button',{name:'打开告警收件箱，1 条未读消息',exact:true});
  await expect(bell).toBeVisible();
  await bell.click();
  await expect(page.getByRole('heading',{name:'安全帽检测消息'})).toBeVisible();
  await expect(page.locator('.alert-message-list')).toContainText('检测到疑似未佩戴安全帽');
  await expect(page.locator('.alert-message-list')).toContainText('已自动登记');
  await expect(page.getByRole('button',{name:'确认并入库'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'误报忽略'})).toHaveCount(0);
  await expect.poll(state.reads).toBe(1);
  await expect(page.locator('.alert-inbox-fab-badge')).toHaveCount(0);
  await page.setViewportSize({width:1366,height:768});
  await page.screenshot({path:info.outputPath('messages-inbox.png'),animations:'disabled'});
});

test('pending notices are read independently while manual review stays on the dashboard',async({page})=>{
  await setup(page,.44);
  await page.getByRole('button',{name:'打开告警收件箱，1 条未读消息',exact:true}).click();
  await expect(page.locator('.alert-message-list')).toContainText('待复核');
  await expect(page.getByRole('button',{name:'确认并入库'})).toHaveCount(0);
  await page.getByRole('button',{name:'告警看板',exact:true}).click();
  await expect(page.getByRole('button',{name:'确认告警',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'误报忽略',exact:true})).toBeVisible();
});

test('a new automatic message shows one toast even when the same record is polled again',async({page})=>{
  await setup(page,.9,true);
  await expect(page.getByText('安全帽告警已自动登记',{exact:true})).toBeVisible({timeout:8000});
  await expect(page.locator('.alert-toast')).toHaveCount(1);
  await page.getByRole('button',{name:'关闭提醒'}).click();
  await page.waitForTimeout(2500);
  await expect(page.locator('.alert-toast')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'打开告警收件箱，1 条未读消息',exact:true})).toBeVisible();
});
