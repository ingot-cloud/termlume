const test = require('node:test');
const assert = require('node:assert/strict');
const { render, sorted, parameters } = require('../src/ui/command-library.js');
const defaults = require('../src/command-defaults.json');

test('command ordering preserves ties and does not mutate saved records', () => {
  const commands = [{id:'a',order:20},{id:'b',order:0,pinned:true},{id:'c',order:20}];
  assert.deepEqual(sorted(commands).map(s=>s.id), ['b','a','c']);
  assert.deepEqual(commands.map(s=>s.id), ['a','b','c']);
});

test('editable command parameters remain single quoted arguments and are replaced once', () => {
  assert.deepEqual(parameters('tail -n {{lines}} {{path}}; echo {{path}}'), ['lines','path']);
  assert.equal(render('tail -n {{lines}} {{path}}', {lines:12,path:"/tmp/中文 ' {{service}}.log"}), "tail -n 12 '/tmp/中文 '\\'' {{service}}.log'");
  assert.equal(render('journalctl --unit={{service}}', {service:'nginx.service'}), "journalctl --unit='nginx.service'");
  assert.equal(render("docker ps --format '{{.Names}}'"), "docker ps --format '{{.Names}}'");
  for (const lines of [0,10001,1.5,'1; id']) assert.throws(()=>render('{{lines}}',{lines}), /行数/);
  assert.throws(()=>render('{{path}}',{path:'relative'}), /绝对路径/);
  assert.throws(()=>render('{{service}}',{service:'nginx; id'}), /服务名/);
});

test('all built-in command templates can be edited and rendered with host parameters', () => {
  assert.equal(defaults.length, 31);
  assert.equal(new Set(defaults.map(s=>s.id)).size, 31);
  assert.equal(new Set(defaults.map(s=>s.builtin)).size, 31);
  assert.equal(new Set(defaults.map(s=>s.tags[0])).size, 6);
  assert.equal(defaults.filter(s=>s.tags[0]==='Docker').length, 6);
  assert.deepEqual(sorted(defaults).filter(s=>s.pinned).map(s=>s.builtin),
    ['disk','directory','ports','port','java','services','cpu-top','memory-top']);
  for(const snippet of defaults) {
    const command = render(snippet.command, {
      path:'/var/log/测试.log',service:'sshd.service',lines:100,directory:'.',port:8080,container:'web_1',limit:10
    });
    assert(!/\{\{|[\r\n]/.test(command));
    assert(!/\bsudo\b/.test(command));
  }
});

test('command arguments are bounded, quoted once and preserve unrelated templates', () => {
  assert.deepEqual(parameters('{{port}} {{pid}} {{keyword}} {{port}} {{container}} {{directory}} {{limit}}'),
    ['port','pid','keyword','container','directory','limit']);
  const preset = (builtin, values) => render(defaults.find(s=>s.builtin===builtin).command, values);
  assert.equal(preset('port', {port:65535}), "ss -lntup 'sport = :65535'");
  assert.equal(preset('docker-logs', {container:'api.v2-backend_1',lines:200}), "docker logs --tail 200 -f 'api.v2-backend_1'");
  assert.equal(preset('directory', {directory:"./工作 区 ' {{port}}"}), "du -h --max-depth=1 -- './工作 区 '\\'' {{port}}' | sort -hr");
  assert.equal(render('ps -p {{pid}} | grep -F -- {{keyword}} # {{.Names}}', {pid:42,keyword:"don't $(echo x)"}),
    "ps -p 42 | grep -F -- 'don'\\''t $(echo x)' # {{.Names}}");
  for (const [key, invalid] of Object.entries({
    pid:[0,-1,2147483648], port:[0,65536,1.1,'80; id'], limit:[0,10001,'1'],
    directory:['-delete','/bad\npath','/大'.repeat(1100)], container:['--help','a b','a;id','a'.repeat(256)],
    keyword:['  ','a\nb','a\u0085b']
  })) {
    for (const value of [undefined, ...invalid]) assert.throws(()=>render(`{{${key}}}`,{[key]:value}));
  }
  assert.throws(()=>render('{{keyword}}'.repeat(5),{keyword:'a'.repeat(4096)}), /16384/);
});
