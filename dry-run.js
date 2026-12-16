/* TraceLab: an opt-in recorder for small learning programs.
 * Compiled code is instrumented only in main. The original editor buffer and
 * ordinary runs never use the rewritten copy. The viewer never evaluates code.
 */
(function (root) {
  'use strict';
  const maxSteps = 200, maxItems = 32, maxNames = 16;
  const supported = lang => ['c','cpp','java','python','sql',...scriptLanguages,...previewLanguages].includes(lang);
  const compact = s => String(s).trim().replace(/\s+/g, ' ').slice(0, 220);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const sequence = (n, fn) => Array.from({length: n}, (_, i) => fn(i));

  // Python emits a bounded JSON result through Pyodide's return channel. A line
  // event happens BEFORE that line, so the observed changes belong to the last
  // executed line in the same frame. Never invoke repr() on user-defined types.
  function pythonProgram(source) {
    return `
def _tracelab_record(source):
    import sys, json
    filename = '<TraceLab>'
    code = compile(source, filename, 'exec')
    history, frames = [], {}
    limits = [False, False, False]
    ticks = 0
    def atom(x):
        if type(x) is str:
            return repr(x[:80]) + ('…' if len(x)>80 else '')
        if type(x) is int and x.bit_length() > 330:
            return '<large integer>'
        if type(x) in (int, float, bool, type(None)):
            return repr(x)
        return None
    def collect(frame, lineno):
        data = {}
        for key, val in frame.f_locals.items():
            if type(key) is not str or key.startswith('__'):
                continue
            if type(val) is list or type(val) is tuple:
                if len(val) > ${maxItems}:
                    limits[1] = True
                field = [atom(item) or '…' for item in val[:${maxItems}]]
            else:
                field = atom(val)
            if field is None:
                continue
            if len(data) >= ${maxNames}:
                limits[2] = True
                break
            data[key] = field
        scope = frame.f_code.co_name
        if data and (not history or data != history[-1][2] or scope != history[-1][1]):
            if len(history) >= ${maxSteps}:
                limits[0] = True
                sys.settrace(None)
                return
            history.append([lineno, scope, data])
    def trace(frame, event, arg):
        nonlocal ticks
        if frame.f_code.co_filename != filename or frame.f_code.co_name in ('<listcomp>', '<dictcomp>', '<setcomp>', '<genexpr>'):
            return None
        ticks += 1
        if ticks > 20000:
            limits[0] = True
            sys.settrace(None)
            return None
        if event in ('line', 'return'):
            last = frames.get(frame)
            if last:
                collect(frame, last)
            if event == 'return':
                frames.pop(frame, None)
            else:
                frames[frame] = frame.f_lineno
        return trace
    env = {'__name__': '__main__'}
    old = sys.gettrace()
    try:
        sys.settrace(trace)
        exec(code, env)
    finally:
        sys.settrace(old)
        frames.clear()
    return json.dumps([history, limits])
_tracelab_record(${JSON.stringify(source)})
`;
  }

  function pythonResult(source, result) {
    const [rows, limits] = JSON.parse(result);
    const lines = source.split('\n');
    return {
      frames: rows.map(([line, scope, values]) => ({
        line, scope: scope === '<module>' ? 'main' : scope, values, code: compact(lines[line - 1] || '')
      })),
      limited: limits[0], clipped: limits[1], namesLimited: limits[2]
    };
  }

  // Find balanced groups on the editor's length-preserving comment/string mask.
  function closeAt(mask, start, left, right) {
    let depth = 0;
    for (let i = start; i < mask.length; i++) {
      if (mask[i] === left) depth++;
      else if (mask[i] === right && --depth === 0) return i;
    }
    return -1;
  }
  function commaList(text) {
    const parts = [];
    let start = 0, depth = 0;
    for (let i = 0; i < text.length; i++) {
      if ('([{'.includes(text[i])) depth++;
      if (')]}'.includes(text[i])) depth--;
      if (text[i] === ',' && !depth) {
        parts.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(text.slice(start).trim());
    return parts;
  }
  function entry(mask, java) {
    const main = java ? /\b(?:static\s+(?:public\s+)?void\s+)main\s*\(/g : /\b(?:int|signed|void|auto)\s+main\s*\(/g;
    for (const m of mask.matchAll(main)) {
      const end = closeAt(mask, m.index + m[0].length - 1, '(', ')');
      if (end < 0) break;
      const body = /^\s*(?:throws\s+[\w.,\s]+)?\s*\{/.exec(mask.slice(end + 1));
      if (body) return end + body[0].length;
    }
    return -1;
  }

  function compilePlan(lang, source, mask, token) {
    const java = lang === 'java', cpp = lang === 'cpp';
    const open = entry(mask, java);
    if (open < 0 || /^\s*#\s*(?:if|ifdef|ifndef|define|include)/m.test(mask.slice(open + 1)))
      return {error: 'Dry run needs a main function with a simple body. Use Run & trace for this program.'};
    const end = closeAt(mask, open, '{', '}');
    if (end < 0) return {error: 'Close the main function before recording a dry run.'};
    const marker = '@' + token + ':';
    const sites = [], patches = [], variables = new Map(), scopes = [[]];
    const names = new Set();
    let skipped = false, namesLimited = false;
    const lineOffsets = [0];
    for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineOffsets.push(i + 1);
    function lineOf(pos) {
      let lo = 0, hi = lineOffsets.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (lineOffsets[mid] <= pos) lo = mid; else hi = mid;
      }
      return lo + 1;
    }
    function register(name, type, isArray, size, vector) {
      scopes.at(-1).push([name, variables.get(name)]);
      if (!type || !names.has(name) && names.size >= maxNames) {
        if (type) namesLimited = true;
        variables.set(name, null);
        return;
      }
      names.add(name);
      variables.set(name, {name, type, isArray, size, vector});
    }
    function popScope() {
      for (const [key, prior] of scopes.pop().reverse()) {
        if (prior === undefined) variables.delete(key); else variables.set(key, prior);
      }
    }
    function emit(value, idx, meta, site) {
      const id = sites.push({...site, name: meta.name, type: meta.type, size: meta.size}) - 1;
      if (java) return token + '.p(' + id + ',' + idx + ',' + value + ');';
      const type = meta.type;
      const [fmt, cast] = /float|double/.test(type) ? ['%.15g','double'] :
        /unsigned|size_t/.test(type) ? ['%llu','unsigned long long'] : ['%lld','long long'];
      return 'if(' + token + 'count++<=' + maxSteps*2 + ')fprintf(stderr,"' + marker + id +
        ':%d:' + fmt + '\\n",(int)(' + idx + '),(' + cast + ')(' + value + '));';
    }
    function markTarget(target, site, allowPost=false) {
      const match = /^([A-Za-z_]\w*)(?:\s*\[\s*([A-Za-z_]\w*|\d+)\s*((?:[+-]\s*\d+|\+\+|--)?)\s*\])?$/.exec(target.trim());
      if (!match) {skipped = true; return '';}
      const [, name, index, offset] = match, meta = variables.get(name);
      if (!meta || meta.isArray !== !!index) {skipped = true; return '';}
      if (!index) return emit(name, '-1', meta, site);
      // Reconstruct the previous subscript from the updated counter. An
      // expression with arbitrary side effects is never evaluated a second time.
      const post=offset==='++'||offset==='--';
      const variable=variables.get(index);
      if (post&&!allowPost || !/^\d+$/.test(index) && (!variable || variable.isArray)) {skipped = true; return '';}
      const subscript=index+(post?(offset==='++'?'-1':'+1'):offset);
      const cell=emit(name+'['+subscript+']',subscript,meta,site);
      return post?cell+emit(index,'-1',variable,site):cell;
    }
    function markTogether(targets,site) {
      // scanf, chained reads and swap can change an index in the same
      // statement that writes a cell. The old subscript is no longer known.
      const writes=new Set(targets.filter(t=>/^[A-Za-z_]\w*$/.test(t)));
      const unstable=targets.some(t=>/(\+\+|--|[=(])/.test(t));
      return targets.map(t=>{
        const index=/\[\s*([A-Za-z_]\w*)/.exec(t);
        if(index&&(unstable||writes.has(index[1]))){skipped=true;return '';}
        return markTarget(t,site);
      }).join('');
    }
    function initialArray(meta, site) {
      const name = meta.name, k = token + 'i';
      const n = java ? name + '.length' : meta.vector ? name + '.size()' : 'sizeof(' + name + ')/sizeof(' + name + '[0])';
      const start = emit('(' + n + ')', '-2', meta, site);
      return start + 'for(int ' + k + '=0;' + k + '<' + maxItems + '&&' + k + '<' + n + ';++' + k + '){' +
        emit(name + '[' + k + ']', k, meta, site) + '}';
    }
    function declare(text, site) {
      const decl = /^(?:(?:final|const|static|register)\s+)*(?:(?:std::)?(vector)\s*<\s*)?((?:(?:un)?signed\s+)?(?:long\s+long|long\s+double|long|short|int|float|double|char|bool|boolean|byte|size_t|String))\s*(?:>)?\s*(\[\s*\])?\s*([A-Za-z_]\w*\b[\s\S]*)$/.exec(text);
      if (!decl || !java && decl[2] === 'String' || !decl[1] && !decl[3] && !/\s/.test(text.slice(0,text.length-decl[4].length))) return null;
      let log = '';
      for (const part of commaList(decl[4])) {
        const d = /^(\w+)\s*(?:\[([^\]]*)\])?\s*(.*)$/s.exec(part);
        if (!d) continue;
        const [,name,len,rhs] = d;
        const array = !!(decl[1] || decl[3] || len !== undefined);
        const size = /^\d+$/.test((len || '').trim()) ? Number(len) : null;
        const supported = !/^\[/.test(rhs) && !/\[\s*\]\s*\[/.test(text);
        register(name, supported ? decl[2] : '', array, size, !!decl[1]);
        const meta = variables.get(name);
        if (!meta) {skipped = true; continue;}
        if (array) {
          // C arrays without initializers may contain indeterminate values.
          if (/^(?:=\s*)?\{/.test(rhs) || java && /^=\s*new\s+\w+\s*\[/.test(rhs) ||
              meta.vector && /^(?:\(|=)/.test(rhs)) log += initialArray(meta,site);
        } else if (/^=/.test(rhs) || cpp && /^\{/.test(rhs)) {
          log += emit(name,'-1',meta,site);
        }
      }
      return log;
    }
    function inspect(text, site, original) {
      const decl = declare(text,site);
      if (decl !== null) return {log:decl};
      let m = /^(?:std::)?scanf\s*\(([\s\S]*)\)$/.exec(text);
      if (m && !java) {
        const args = commaList(m[1]).slice(1);
        const format = /^((?:std::)?scanf\s*\(\s*)"([^"]*)"/.exec(original)?.[2] || '';
        if (!args.length || !/^(?:\s*%(?:hh|ll|[hlL])?[diuxXofeEgGcs]\s*)+$/.test(format) ||
            /%s/.test(format) || args.some(a=>!a.startsWith('&'))) {skipped=true;return {log:''};}
        const log=markTogether(args.map(a=>a.slice(1).trim()),site);
        return {log, guard:'==' + args.length};
      }
      if (cpp && /^(?:std::)?cin\s*>>/.test(text)) {
        const log = markTogether(text.split('>>').slice(1).map(arg=>arg.trim()),site);
        return {log, guard:''};
      }
      if (cpp && (m=/^(?:std::)?swap\s*\(([^()]*)\)$/.exec(text))) {
        return {log:markTogether(commaList(m[1]),site)};
      }
      m = /^(?:(?:\+\+|--)\s*)?(\w+(?:\s*\[[^\]]+\])?)\s*(?:[+\-*/%&|^]?=(?!=)|\+\+|--)/.exec(text) ||
          /^(?:\+\+|--)\s*(\w+(?:\s*\[[^\]]+\])?)$/.exec(text);
      if (m) {
        const idx=/\[/.test(m[1]);
        if (idx && /(?:\+\+|--|[^=!<>]=|&\s*\w)/.test(text.slice(m[0].length))) {skipped=true;return {log:''};}
        return {log:markTarget(m[1],site,true)};
      }
      if (/\b\w+\s*(?:\[.+\]\s*)?(?:[+\-*/]?=(?!=)|\+\+|--)/.test(text)) skipped=true;
      return {log:''};
    }
    function loop(header,pos) {
      const m=/^for\s*\(\s*(?:(?:(?:final|const)\s+)?(int|long|short|double|float|char|size_t|auto)\s+)?(\w+)\s*(?:=|:|;)/.exec(header);
      if (!m) return '';
      if (m[1]) register(m[2],m[1]==='auto'?'':m[1],false,null,false);
      return markTarget(m[2],{line:lineOf(pos),code:compact(source.slice(pos,pos+header.length)),group:pos,loop:true});
    }
    // Walk statements without splitting on for-header semicolons or initializer
    // braces. Wrap a single unbraced body together with its probes, preserving
    // the control relationship (including dangling else).
    function skip(i) {while(i<end && /\s/.test(mask[i])) i++;return i;}
    function walk(start, stop, level) {
      if(level>64)throw new Error('This program is nested too deeply for dry run.');
      let p=skip(start);
      while(p<stop) {
        let loopLog='', prefix=false;
        const begin=p;
        scopes.push([]);
        for (;;) {
          const ctrl=/^(?:if|else\b|while|for|switch|do\b|synchronized)\b/.exec(mask.slice(p));
          if (!ctrl) break;
          const kind=ctrl[0], at=p;
          p=skip(p+kind.length);
          if(kind!=='else'&&kind!=='do'){
            if(mask[p]!=='(')break;
            const q=closeAt(mask,p,'(',')');
            if(q<0)throw new Error('Check the parentheses before using dry run.');
            if(kind==='for')loopLog+=loop(mask.slice(at,q+1),at);
            p=skip(q+1);
          }
          prefix=true;
        }
        if(!prefix)popScope();
        if(mask[p]==='{'){
          const q=closeAt(mask,p,'{','}');
          if(q<0||q>stop)throw new Error('Check the braces before using dry run.');
          if(loopLog)patches.push([p+1,p+1,loopLog]);
          scopes.push([]);
          walk(p+1,q,level+1);
          popScope();
          p=q+1;
        } else {
          const at=p;
          while (p<stop&&mask[p]!==';') {
            if ('([{'.includes(mask[p])) {
              const q=closeAt(mask,p,mask[p],{ '(':')','[':']','{':'}' }[mask[p]]);
              if(q<0)throw new Error('Check the brackets before using dry run.');
              p=q+1;
            } else p++;
          }
          if(p<stop){
            const original=source.slice(at,p);
            const site={line:lineOf(at),code:compact(original+';'),group:at};
            const {log,guard}=inspect(mask.slice(at,p).trim(),site,original);
            if (log||loopLog) {
              const body = guard !== undefined && log ? 'if(('+original+')'+guard+'){'+log+'}' : original+';'+log;
              patches.push([at,p+1,prefix?'{'+loopLog+body+'}':body]);
            }
            p++;
          }
        }
        if(prefix)popScope();
        p=skip(p);
        if(p<=begin)throw new Error('Dry run cannot follow this statement.');
      }
    }
    walk(open+1,end,0);
    if(!sites.length)return {error:'No supported changes found in main. Try a numeric assignment, a swap or a loop with a one-dimensional array.'};
    let code=source;
    for (const [a,b,copy] of patches.reverse()) code=code.slice(0,a)+copy+code.slice(b);
    if(java){
      code+='\nclass '+token+'{static int count;static void p(int s,int i,Object v){if(count++>'+maxSteps*2+')return;'+
        'String t=String.valueOf(v).replace("\\n","\\\\n").replace("\\r","\\\\r");'+
        'System.err.println("'+marker+'"+s+":"+i+":"+(t.length()>80?t.substring(0,80)+"…":t));}}\n';
    }else{
      code='#include <stdio.h>\nstatic unsigned long '+token+'count=0;\n#line 1\n'+code;
    }
    if (code.length>18000)return {error:'The recording copy exceeds the hosted compiler limit. Use a smaller example or Run & trace.'};
    return {code, sites, marker, skipped, namesLimited};
  }


  const scriptLanguages=['javascript','typescript','go','swift','ruby','php','perl','bash'];
  const previewLanguages=['html','css','kotlin'];
  function mode(lang) {
    return lang==='sql'?'rows':previewLanguages.includes(lang)?'source':'values';
  }

  // Emit only a simple variable reference after the statement executes. Keep
  // expression evaluation in its own language, including reads and increments.
  function scriptPlan(lang,source,mask,token) {
    const marker='@'+token+':', sites=[], patches=[], names=new Set();
    const js=lang==='javascript'||lang==='typescript';
    let skipped=false, namesLimited=false;
    function add(at,insert){patches.push({at,insert});}
    const go=lang==='go',php=lang==='php',perl=lang==='perl',bash=lang==='bash';
    const ruby=lang==='ruby',swift=lang==='swift';
    const noPlan=()=>({code:source,marker,sites:[],sourceOnly:true});
    if(bash&&/<<-?\s*['"]?\w+/.test(mask) || ruby&&/^\s*(?:def|class|module)\b/m.test(mask) ||
        php&&/\b(?:namespace|declare)\b/.test(mask) || perl&&/^\s*(?:sub|package)\s/m.test(mask))return noPlan();
    // The JavaScript recorder is provided by the same isolated runner as
    // prompt and console. Other languages write tagged events to stderr.
    const prefix=marker.replace(/[^a-zA-Z0-9@:]/g,'');
    let header='';
    if(lang==='typescript'){
      header='let '+token+'N=0;function '+token+'(s:number,v:any){if('+token+'N++>200)return;'+
        'const atom=(x:any)=>typeof x==="string"?x.slice(0,80):typeof x==="boolean"||typeof x==="number"||x===null?x:"…";'+
        'const a=Array.isArray(v);console.error("'+prefix+'"+s+":"+(a&&v.length>32?-4:-3)+":"+JSON.stringify(a?v.slice(0,32).map(atom):atom(v)));}\n';
    }else if(go){
      const pkg=/^\s*package\s+\w+[ \t]*(?:;|\n)/m.exec(mask);
      if(!pkg)return noPlan();
      add(pkg.index+pkg[0].length,'import '+token+'json "encoding/json";\n');
      add(source.length,'\nvar '+token+'N int\nfunc '+token+'(s string, v interface{}) { if '+token+'N>200{return};'+
        token+'N++; b,e:='+token+'json.Marshal(v); if e==nil { println("'+prefix+'"+s+":-3:"+string(b)) } }\n');
    }else if(swift){
      header='import Foundation\nvar '+token+'N = 0\nfunc '+token+'(_ s: Int, _ v: Any) { if '+token+'N > 200 { return }; '+token+'N += 1; '+
        'let t = String(describing: v).replacingOccurrences(of: "\\n", with: "\\\\n").replacingOccurrences(of: "\\r", with: "\\\\r"); '+
        'FileHandle.standardError.write(Data((".MARK." + String(s) + ":-3:" + String(t.prefix(1024)) + "\\n").utf8)) }\n';
      header=header.replace('.MARK.',prefix);
    }else if(ruby){
      header='require "json"\n'+token.toLowerCase()+'_n = 0\n'+token.toLowerCase()+' = lambda do |s,v|\n'+
        '  if '+token.toLowerCase()+'_n <= 200\n    '+token.toLowerCase()+'_n += 1\n'+
        '    a = v.is_a?(Array)\n    warn("'+prefix+'"+s.to_s+((a && v.length>32) ? ":-4:" : ":-3:")+JSON.generate(a ? v.first(32) : v))\n  end\nend\n';
    }else if(php){
      const tag=/<\?php\b/i.exec(mask);
      if(!tag)return noPlan();
      add(tag.index+tag[0].length,' function '+token+'($s,$v){static $n=0;if($n++>200)return;'+
        '$a=is_array($v);fwrite(STDERR,"'+prefix+'".$s.($a && count($v)>32?":-4:":":-3:").json_encode($a?array_slice($v,0,32):$v)."\\n");} ');
    }else if(perl){
      header='use JSON::PP (); my $'+token+'N=0; sub '+token+' { return if $'+token+'N++>200; my ($s,$v)=@_;'+
        'print STDERR "'+prefix.replace('@','\\@')+'".$s.":-3:".JSON::PP->new->allow_nonref->ascii->encode($v)."\\n"; }\n';
    }else if(bash){
      header=token+'N=0\n'+token+'(){ (('+token+'N++ > 200)) && return 0; local site=$1 kind=$2 v; shift 2; '+
        'printf "'+prefix+'%s:%s:" "$site" "$kind" >&2; for v in "$@"; do '+
        'v=$'+'{v:0:80}; v=$'+'{v//$\x27\\n\x27/ }; v=$'+'{v//$\x27\\r\x27/ }; printf "%s\\t" "$v" >&2; done; printf "\\n" >&2; }\n';
    }
    if(header){
      // Keep executable scripts' first line and JS strict mode intact.
      const pre=/^(?:#![^\n]*\n)?(?:[ \t]*["']use strict["'];?[ \t]*(?:\n|$))?/.exec(source)[0];
      add(pre.length,header);
    }
    function probe(name,site){
      if(!/^(?:[$@])?[A-Za-z_]\w*$/.test(name))return '';
      if(!names.has(name)&&names.size>=maxNames){namesLimited=true;return '';}
      names.add(name);
      const id=sites.push({...site,name})-1;
      if(lang==='javascript')return 'console.'+token+'('+id+','+name+');';
      if(go)return token+'("'+id+'",'+name+');';
      if(ruby)return token.toLowerCase()+'.call('+id+','+name+');';
      if(bash){
        const isArray=arrays.has(name);
        return token+' '+id+(isArray?' -6 "$'+'{'+name+'[@]:0:32}"':' -5 "$'+name+'"')+';';
      }
      return token+'('+id+','+(perl&&name.startsWith('@')?'\\':'')+name+');';
    }

    const arrays=new Set();
    function inspect(raw,original,pos,at,line,delimiter){
      let text=raw.trim().replace(/^<\?php\s*/,'').trim();
      if(!text)return;
      let targets=[], loop=false;
      const header=delimiter==='{';
      if(header||ruby||bash){
        const each=js?/^for\s*\(\s*(?:(?:const|let|var)\s+)?(\w+)\s+(?:of|in)\b/:
          go?/^for\s+(?:\w+\s*,\s*)?(\w+)\s*:?=\s*range\b/:
          swift?/^for\s+(\w+)\s+in\b/:
          php?/^foreach\s*\(.*?\bas\s+(?:\$\w+\s*=>\s*)?&?(\$\w+)/:
          perl?/^foreach\s+(?:my\s+)?(\$\w+)|^for\s+(?:my\s+)?(\$\w+)/:
          ruby?/\bdo\s*\|\s*(\w+)\s*\|\s*$/:
          /^for\s+(\w+)\s+in\b/;
        const m=each.exec(text) || (header && /^for\s*\(?\s*(?:(?:my|let|var)\s+)?(\$?\w+)\s*:?=/.exec(text));
        if(m&&(m[1]||m[2])!=='_'){
          targets=[m[1]||m[2]];loop=true;
          if(bash){
            const after=/^[ \t;]*do\b/.exec(mask.slice(at));
            if(!after)return;
            at+=after[0].length;
          }
        }else if(header)return;
      }
      if(!loop){
        if(bash)text=text.replace(/^(?:do|then)\s+/,'');
        const assignment=text.replace(/^(?:(?:var|let|const|my|our|local|final|export)\s+)/,'');
        const target=/^([@$]?[A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?::\s*[\w.<>,? \[\]]+)?\s*(?::?=(?!=|>)|[-+*/%.]=|\+\+|--)/.exec(assignment);
        if(go&&/^fmt\.(?:Scan|Scanln|Scanf)\s*\(/.test(text)){
          targets=[...text.matchAll(/&\s*(\w+)/g)].map(m=>m[1]);
        }else if(bash&&/^read\s+/.test(text)){
          const read=/^read\s+(?:-r\s+)?(-a\s+)?(\w+(?:\s+\w+)*)(?:\[(\$?\w+)\])?$/.exec(text);
          if(read){
            targets=read[2].split(/\s+/);
            if(read[1])arrays.add(targets[0]);
            if(read[3])arrays.add(targets.at(-1));
          }
        }else if(bash&&/^\(\(\s*(\w+)\s*(?:[+*/%-]=|[+-]{2}|=)/.test(text)){
          targets=[/^\(\(\s*(\w+)/.exec(text)[1]];
        }else if(target){
          let name=target[1];
          if(bash&&/^\w+\s*(?:\+?=\s*\(|\[)/.test(text))arrays.add(name);
          if(perl&&/^\$\w+\[/.test(assignment))name='@'+name.slice(1);
          targets=[name];
          const post=js&&/^\w+\[\s*([A-Za-z_]\w*)\s*(?:\+\+|--)\s*\]/.exec(assignment);
          if(post)targets.push(post[1]);
          if(js&&/^(?:let|const|var)\s/.test(text)){
            for(const part of commaList(assignment).slice(1)){
              const more=/^(\w+)\s*(?::[^=]+)?=(?!=)/.exec(part);
              if(more)targets.push(more[1]);
            }
          }
        }else if(js&&/^\[/.test(assignment)){
          // Observe each array once after destructuring, without evaluating
          // the index or right-hand side a second time.
          const close=closeAt(assignment,0,'[',']');
          if(close>0&&/^\s*=(?!=|>)/.test(assignment.slice(close+1))){
            const parts=commaList(assignment.slice(1,close));
            const names=parts.map(p=>/^([A-Za-z_]\w*)\s*(?:\[\s*(?:\w+)\s*\])?$/.exec(p.trim())?.[1]);
            if(names.every(Boolean))targets=[...new Set(names)];
          }
        }else if((js||php||swift||go||ruby||perl)&&/^[[(]?\s*[$@]?\w+(?:\s*,\s*[$@]?\w+)+\s*[\])]?\s*:?=(?!=)/.test(assignment)){
          targets=assignment.split('=')[0].match(/[$@]?\w+/g)||[];
        }else if(js&&/^\w+\.(?:push|pop|shift|unshift|sort|reverse|splice)\s*\(/.test(text) ||
            swift&&/^\w+\.(?:append|sort|reverse|removeLast)\(/.test(text) ||
            ruby&&/^\w+\s*<</.test(text)){
          targets=[/^\w+/.exec(text)[0]];
        }else if((php||js||perl)&&/^(?:\+\+|--)(\$?\w+)$/.test(text)){
          targets=[text.slice(2)];
        }
        // Never split an unfinished expression across lines.
        if(delimiter==='\n'&&!/['"\x60]$/.test(original)&&/[=,.:+\-*/%&|?]$/.test(text)&&!/(?:\+\+|--)$/.test(text))targets=[];
        // Spaces separate elements inside a Bash array literal. Outside a
        // literal, an assignment before a command is temporary, so skip it.
        if(bash){
          const literal=/^\w+\+?=\(/.exec(text);
          const arrayLiteral=literal&&closeAt(text,literal[0].length-1,'(',')')===text.length-1;
          if(/&&|\|\||\s[|>]/.test(text)||!arrayLiteral&&/^\w+=\S+\s+\w+/.test(text))targets=[];
        }
      }
      if(!targets.length){if(/(^|[^=!<>])=(?!=|>)/.test(text))skipped=true;return;}
      const site={code:compact(original.replace(/^<\?php\s*/,'')+(delimiter===';'?';':'')),group:pos,line,loop};
      const log=targets.filter(n=>n!=='_'&&(!php||n.startsWith('$'))&&(!perl||/^[$@]/.test(n))).map(n=>probe(n,site)).join('');
      if(!log)return;
      const sep=loop&&(!ruby||header)?' ':delimiter===';'?' ':'; ';
      add(at,sep+log+' ');
    }

    // Only break on statement boundaries outside strings, bracketed literals
    // and loop headers. Leave inline comments in place after the added probes.
    let start=0, line=1, depth=0, literal=0, comment=false;
    for(let i=0;i<=source.length;i++){
      let c=mask[i]||'\n';
      if(c==='\n')comment=false;
      if(comment)continue;
      if(c===' '&&source[i]!==c&&source[i]!=='\t'){
        if(source[i]==='#'||source.startsWith('//',i)){
          const raw=mask.slice(start,i);
          if(!depth&&!literal)inspect(raw,source.slice(start,i).trim(),start,i,line,'\n');
          start=i;comment=true;continue;
        }
        if(source.startsWith('/*',i)){
          const end=source.indexOf('*/',i+2);
          if(end<0)return noPlan();
          line+=source.slice(i,end+2).split('\n').length-1;i=end+1;continue;
        }
        if(/['"\x60]/.test(source[i])){
          const quote=source[i];
          // Strings may contain apparent comments or semicolons.
          while(++i<source.length){
            if(source[i]==='\\')i++;
            else if(source[i]===quote)break;
            else if(source[i]==='\n')line++;
          }
          continue;
        }
      }
      if(c==='('||c==='[')depth++;
      if(c===')'||c===']')depth=Math.max(0,depth-1);
      if(!depth&&c==='{'&&(literal||/[:=,]\s*(?:\[\w*\]\w+)?\s*$/.test(mask.slice(start,i))))literal++;
      else if(!depth&&c==='}'&&literal){literal--;continue;}
      if(go&&c===';'&&/^\s*for\b/.test(mask.slice(start,i)))continue;
      if(!depth&&!literal&&(';\n{}'.includes(c))){
        const raw=mask.slice(start,i);
        const original=source.slice(start,i).trim();
        const at=i+Number(c===';'||c==='{');
        if(raw.trim())inspect(raw,original,start,at,line,c);
        start=i+1;
      }
      if(c==='\n')line++;
    }
    if(!sites.length)return noPlan();
    patches.sort((a,b)=>a.at-b.at);
    let code='',last=0;
    for(const {at,insert} of patches){code+=source.slice(last,at)+insert;last=at;}
    code+=source.slice(last);
    if(code.length>18000)return noPlan();
    return {code,sites,marker,skipped,namesLimited,script:true,token};
  }

  function parseEvent(plan,raw,idx){
    if(idx===-5)return raw.replace(/\t$/,'').slice(0,84);
    if(idx===-6)return raw?raw.replace(/\t$/,'').split('\t').slice(0,maxItems).map(v=>v.slice(0,84)):[];
    if(/^-?\d+$/.test(raw))return raw.slice(0,84);
    let value;
    try{value=JSON.parse(raw);}catch{return raw.slice(0,84);}
    const atom=x=>x===null?'null':typeof x==='object'?'…':typeof x==='string'?JSON.stringify(x.slice(0,80)):String(x);
    if(Array.isArray(value))return value.slice(0,maxItems).map(atom);
    return atom(value);
  }

  function sourceSteps(lang,source,maskSource){
    const mask=maskSource(source,lang), frames=[];
    const lines=source.split('\n'), visible=mask.split('\n');
    let limited=false;
    function push(i,code,name,value,note){
      if(frames.length>=maxSteps){limited=true;return;}
      frames.push({line:i+1,code:compact(code),values:{[name]:compact(value)},scope:'source',note});
    }
    if(lang==='html'||lang==='css'){
      const re=lang==='html'?/<([a-z][\w-]*)\b[^>]*>/ig:/([^{}]+)\{([^{}]*)\}/g;
      let start=0, line=0;
      for(const m of mask.matchAll(re)){
        const at=m.index+m[0].search(/\S/);
        line+=mask.slice(start,at).split('\n').length-1;start=at;
        const raw=source.slice(at,m.index+m[0].length).trim();
        if(lang==='html'){
          if(/^(?:html|head|body)$/i.test(m[1]))continue;
          const tag=m[1].toLowerCase();
          const desc={h1:'the main heading',title:'the page title',p:'a paragraph',a:'a link',img:'an image',button:'a button',div:'a container',form:'a form',ul:'a bulleted list',li:'a list item',input:'an input field',script:'a script',style:'a stylesheet'};
          push(line,raw,'Element','<'+tag+'>','This tag defines '+(desc[tag]||'a '+tag+' element')+'.');
        }else{
          const selector=raw.split('{')[0].trim();
          const properties=m[2].split(';').map(p=>p.split(':')[0].trim()).filter(Boolean);
          push(line,raw,'Selector',selector,'This rule sets '+(properties.join(', ')||'styles')+' for matching elements.');
        }
        if(limited)break;
      }
    }
    if(!frames.length){
      for(let i=0;i<lines.length&&!limited;i++){
        const s=visible[i].trim();
        if(!s||/^[{};]+$/.test(s))continue;
        const decl=/^(?:val|var|let|const)\s+(\w+)/.exec(s);
        const label=decl?'Declare '+decl[1]:/^(?:for|while|do)\b/.test(s)?'Loop':
          /^(?:if|when|switch)\b/.test(s)?'Condition':/^(?:fun|func|function)\b/.test(s)?'Function':
          /\b(?:print\w*|puts|echo|console\.log)\b/.test(s)?'Output':/=(?!=)/.test(s)?'Assignment':'Statement';
        push(i,lines[i],'Action',label,decl?'This line declares '+decl[1]+'.':
          label==='Loop'?'This loop can repeat its body. Each source line appears once in this view.':
          label==='Output'?'This statement requests output.':'Follow this line in source order.');
      }
    }
    return {frames,limited,mode:'source'};
  }

  function sqlRows(source,stdout,maskSource){
    const text=String(stdout||'').replace(/\r\n/g,'\n').replace(/\n$/,'');
    const rows=text?text.split('\n'):[];
    const mask=maskSource(source,'sql');
    const reads=[...mask.matchAll(/\b(?:select|values|pragma|returning)\b/ig)];
    const offset=reads.length===1?reads[0].index:0;
    const line=source.slice(0,offset).split('\n').length;
    const statement=compact(source.slice(offset).split('\n')[0])||'SQL';
    const frames=rows.slice(0,maxSteps).map((row,i)=>({line,scope:'SQL result',code:statement,
      values:{Row:String(i+1),Result:row.slice(0,220)},note:'Output line '+(i+1)+' of '+rows.length+'. Read the exact result in the console.'}));
    if(!frames.length)frames.push({line,scope:'SQL result',code:statement,values:{Result:'No output'},note:'The statement completed without printing a result.'});
    return {frames,limited:rows.length>maxSteps,mode:'rows'};
  }

  function decode(plan, stderr) {
    const frames=[], state=Object.create(null);
    let latest=null, limited=false, clipped=false, skippedEvent=false, count=0;
    const pattern=new RegExp(plan.marker+'(\\d+):(-?\\d+):([^\\r\\n]*)\\r?\\n','g');
    const clean=String(stderr || '').replace(pattern,(whole,s,i,raw)=>{
      const site=plan.sites[Number(s)], idx=Number(i);
      if(!site || !Number.isInteger(idx))return whole;
      if(++count>maxSteps*2 || frames.length>=maxSteps && latest?.group!==site.group){limited=true;return '';}
      const key=site.name;
      let value=raw.slice(0,84);
      if(site.type==='bool')value=value==='0'?'false':'true';
      if(site.type==='char'&&plan.lang!=='java'&&Number.isFinite(Number(value)))value=String.fromCharCode(Number(value));
      if(site.type==='char'||site.type==='String')value=JSON.stringify(value);
      if(plan.script&&[-3,-4,-5,-6].includes(idx)){
        if(idx===-4||raw.length>1024)clipped=true;
        if((plan.lang==='go'||plan.lang==='swift'||plan.lang==='perl')&&raw.startsWith('[')){
          try{if(JSON.parse(raw).length>maxItems)clipped=true;}catch{skippedEvent=true;}
        }
        state[key]=parseEvent(plan,raw,idx);
      }else if(idx===-2){
        const length=Number(raw);
        if(!Number.isSafeInteger(length)||length<0)return '';
        state[key]=Array(Math.min(maxItems,length)).fill(null);
        if(length>maxItems)clipped=true;
      }else if(idx===-1)state[key]=value;
      else {
        if(idx<0||idx>=maxItems){clipped=true;return '';}
        const array=Array.isArray(state[key])?state[key].slice():Array(Math.min(maxItems,site.size||0)).fill(null);
        while(array.length<=idx)array.push(null);
        array[idx]=value;
        state[key]=array;
      }
      // Merge the pieces of one declaration, including the array initializer.
      const piece=key+':'+idx;
      if(!latest||latest.group!==site.group||latest.seen.has(piece)){
        if(frames.length>=maxSteps){limited=true;return '';}
        latest={group:site.group,seen:new Set()};
        frames.push({line:site.line,scope:'main',code:site.code,loop:site.loop,values:null});
      }
      latest.seen.add(piece);
      frames.at(-1).values={...state};
      return '';
    });
    return {frames, stderr:clean, limited, clipped, namesLimited:plan.namesLimited, skipped:plan.skipped||skippedEvent};
  }
  function prepare(lang,source,maskSource) {
    if(!supported(lang))return {error:'Unknown language.'};
    if(mode(lang)!=='values')return {lang,code:source,mode:mode(lang)};
    if(lang==='python')return {lang,code:pythonProgram(source)};
    if(source.length>18000)return {error:'This example exceeds the recording limit. Try a smaller program.'};
    const token='TL'+Math.random().toString(36).slice(2,10);
    const plan=scriptLanguages.includes(lang)?scriptPlan:compilePlan;
    return {lang,...plan(lang,source,maskSource(source,lang),token)};
  }
  function changes(before,after) {
    const result=[];
    for(const name of Object.keys(after)){
      const old=own(before,name)?before[name]:undefined, value=after[name];
      if(Array.isArray(value)){
        if(!Array.isArray(old)){
          result.push({name,old,value});
        }else{
          for(let i=0;i<Math.max(old.length,value.length);i++){
            if(old[i]!==value[i])result.push({name,index:i,old:old[i],value:value[i]});
          }
        }
      }else if(old!==value)result.push({name,old,value});
    }
    for(const name of Object.keys(before))if(!own(after,name))result.push({name,old:before[name]});
    return result;
  }

  // Show a calculation only when its operands and result agree with the
  // recording. Do not evaluate expressions or fill gaps with guessed values.
  function explain(frame, before, delta) {
    if(!delta.length)return 'The recorded values stayed the same.';
    const single=delta.length===1?delta[0]:null;
    const text=frame.code.replace(/;\s*$/,'').trim();
    if(single&&single.index===undefined&&!Array.isArray(single.value)){
      const {name,old,value}=single;
      const assignment=/^(?:(?:const|let|var|int|float|double|long|short|unsigned|final|String|auto)\s+)*(\$?[A-Za-z_]\w*)\s*([+\-*/%]?=)\s*(.+)$/.exec(text);
      if(assignment&&assignment[1]===name){
        const [, ,op,rhs]=assignment;
        const lookup=word=>{
          if(/^-?\d+(?:\.\d+)?$/.test(word))return word;
          if(own(before,word)&&!Array.isArray(before[word]))return before[word];
          const sub=/^(\w+)\[\s*(\w+)\s*\]$/.exec(word);
          if(!sub||!own(before,sub[1])||!Array.isArray(before[sub[1]]))return;
          const idx=/^\d+$/.test(sub[2])?sub[2]:before[sub[2]];
          return before[sub[1]][Number(idx)];
        };
        const math=op==='='?/^(-?\d+(?:\.\d+)?|\$?\w+(?:\[\w+\])?)\s*([+\-*/%])\s*(-?\d+(?:\.\d+)?|\$?\w+(?:\[\w+\])?)$/.exec(rhs.replace(/^\$\(\((.*)\)\)$/,'$1').trim()):[null,name,op[0],rhs];
        if(math){
          const x=lookup(math[1]),y=lookup(math[3]),a=Number(x),b=Number(y);
          const answer={'+':a+b,'-':a-b,'*':a*b,'/':a/b,'%':a%b}[math[2]];
          if([x,y,value].every(v=>v!=null&&v!==''&&Number.isFinite(Number(v)))&&answer===Number(value)){
            return x+' '+math[2]+' '+y+' = '+value+'. Store '+value+' in '+name+'.';
          }
        }
        if(op==='='&&/^\$?\w+(?:\[\w+\])?$/.test(rhs)&&own(before,rhs.split('[')[0])&&lookup(rhs)===value){
          return 'Copy '+rhs+' ('+value+') into '+name+(old!=null?' in place of '+old:'')+'.';
        }
      }
    }
    return delta.slice(0,3).map(({name,index,old,value})=>{
      const label=name+(index===undefined?'':'['+index+']');
      if(value===undefined)return label+' left this scope.';
      if(Array.isArray(value)){
        const seen=value.filter(v=>v!==null).length;
        return seen===value.length?'Track '+name+' with '+seen+' element'+(seen===1?'':'s')+'.':
          'Recorded '+seen+' of '+value.length+' elements in '+name+'.';
      }
      if(old==null)return 'Set '+label+' to '+value+'.';
      return label+' changed from '+old+' to '+value+'.';
    }).join('  ·  ')+(delta.length>3?'  +'+(delta.length-3)+' more':'');
  }
  const api={supported,mode,prepare,decode,pythonResult,changes,explain,sourceSteps,sqlRows};
  if(typeof module!=='undefined'&&module.exports){module.exports=api;return;}
  root.TraceLabDryRun=api;

  function init({run,stopFlow}) {
    const q=id=>document.getElementById(id);
    const panel=q('dryPanel'), slider=q('dryPosition'), history=q('dryHistory');
    let recording=null, current=0, timer=null, rows=[], wantsDry=false;
    const element=(tag,value,cls)=>{
      const item=document.createElement(tag);
      if(value!==undefined)item.textContent=value;
      if(cls)item.className=cls;
      return item;
    };
    function pause(){
      clearInterval(timer);
      timer=null;
      q('dryPlay').textContent='▶ Play';
    }
    function reset(){
      pause();
      wantsDry=false;recording=null;current=0;rows=[];
      const active=supported(q('language').value);
      panel.hidden=!active;q('dryRun').hidden=!active;
      q('dryBody').hidden=true;q('dryCount').hidden=true;q('dryRecord').hidden=false;
      panel.dataset.state='ready';q('dryTitle').textContent='Dry run';
      const lang=q('language').value;
      const hint=lang==='kotlin'?'Kotlin is source only. Step through the code without running it.':
        mode(lang)==='source'?'Step through the source and see the complete browser preview.':
        lang==='sql'?'Run your query once and inspect each line of results.':
        'See how values change in loops, swaps and arrays. Replay each step without running the code again.';
      q('dryHint').textContent=hint;
      q('dryRun').title=hint;
      q('dryRecord').textContent=mode(lang)==='source'?'Explore source':lang==='sql'?'Show results':'Record dry run';
      history.querySelector('tbody').replaceChildren();
      q('dryOutput').textContent='';
      history.querySelector('thead').replaceChildren();
    }
    function message(text,error=false){
      pause();panel.dataset.state=error?'error':'busy';
      q('dryHint').textContent=text;
      q('dryBody').hidden=true;q('dryCount').hidden=true;
      q('dryRecord').hidden=!error;
    }
    function busy(on){
      q('dryRun').disabled=on;
      q('dryRecord').disabled=on;
    }
    function describe(value){
      if(Array.isArray(value))return '['+value.map(v=>v??'·').join(', ')+']';
      return value??'—';
    }
    function deltaAt(i){
      const prev=recording.frames[i-1],item=recording.frames[i];
      return changes(prev?.scope===item.scope?prev.values:{},item.values);
    }
    function select(index,scroll=true){
      const max=recording.frames.length-1;
      rows[current]?.removeAttribute('aria-current');
      current=Math.max(0,Math.min(max,index));
      const row=rows[current], frame=recording.frames[current], delta=deltaAt(current);
      row.setAttribute('aria-current','true');
      slider.value=String(current+1);
      slider.setAttribute('aria-valuetext','Step '+(current+1)+' of '+(max+1));
      q('dryCount').textContent=(current+1)+' / '+(max+1);
      q('dryPrev').disabled=current===0;
      q('dryNext').disabled=current===max;
      if(current===max)pause();
      q('dryPlay').disabled=max===0;
      if(current===max&&max>0)q('dryPlay').textContent='↻ Replay';
      q('dryLine').textContent='Line '+frame.line+' · '+frame.scope+(frame.loop?' · Loop':'');
      q('dryStatement').textContent=frame.code;
      const previous=recording.frames[current-1];
      q('dryChange').textContent=frame.note||explain(frame,previous?.scope===frame.scope?previous.values:{},delta);
      const values=q('dryValues');
      values.replaceChildren();
      for(const [name,value] of Object.entries(frame.values)){
        const array=Array.isArray(value), card=element('div',undefined,array?'dr-array':'dr-variable');
        card.append(element('b',name));
        if(array){
          const cells=element('div',undefined,'dr-cells');
          value.forEach((v,i)=>{
            const item=element('span');
            const changed=delta.some(c=>c.name===name&&(c.index===undefined||c.index===i));
            item.append(element('small','['+i+']'),element('code',v??'·',changed&&v!=null?'dr-set':''));
            cells.append(item);
          });
          if(!value.length)cells.textContent='[ ]';
          card.append(cells);
        }else{
          if(delta.some(c=>c.name===name))card.classList.add('dr-set');
          card.append(element('code',value));
        }
        values.append(card);
      }
      for(const cells of values.querySelectorAll('.dr-cells')){
        const first=cells.querySelector('.dr-set');
        if(first)cells.scrollLeft=first.getBoundingClientRect().left-cells.getBoundingClientRect().left-50;
      }
      if(scroll){
        const r=row.getBoundingClientRect(), view=history.getBoundingClientRect();
        const header=history.querySelector('thead').offsetHeight;
        if(r.bottom>view.bottom||r.top<view.top+header)history.scrollTop+=r.top-view.top-(view.height+header-r.height)/2;
      }
    }
    function show(data){
      if(!data?.frames.length){
        message('No steps to show. Try a short program with a simple assignment.',true);
        return;
      }
      pause();recording=data;current=0;panel.dataset.state='recorded';
      q('dryBody').hidden=false;q('dryCount').hidden=false;q('dryRecord').hidden=true;
      const source=data.mode==='source', sql=data.mode==='rows';
      const lang=q('language').value;
      q('dryTitle').textContent=source?'Dry run · Source steps':sql?'Dry run · Query results':'Dry run';
      q('dryHint').textContent=data.unavailable?'Compiler unavailable · No execution was verified. These are source steps only.':source?(lang==='kotlin'?'Source only · Kotlin execution is unavailable.':
        'Source order · These steps describe the code without recording variable values.'):
        sql?'Actual SQL output, one line at a time.':'Recorded in '+q('file').textContent+' · Select a step to follow the changes.';
      q('dryWatch').textContent=source?'Source details':sql?'Query output':'Last recorded values';
      q('dryResultLabel').textContent=source&&lang==='kotlin'?'Execution':'Final output';
      q('dryLegend').hidden=source;
      history.setAttribute('aria-label',source?'Source steps':sql?'Query results':'Recorded steps and variables');
      slider.max=String(data.frames.length);
      const names=[...new Set(data.frames.flatMap(f=>Object.keys(f.values)))].slice(0,maxNames);
      const head=element('tr');
      for(const label of ['Step','Line','Statement',...names]){
        const th=element('th',label);th.scope='col';head.append(th);
      }
      history.querySelector('thead').replaceChildren(head);
      rows=data.frames.map((frame,i)=>{
        const row=element('tr'), changed=new Set(deltaAt(i).map(c=>c.name));
        row.dataset.step=i;
        const jump=element('button',i+1);
        jump.type='button';jump.setAttribute('aria-label','Go to step '+(i+1)+', line '+frame.line);
        const num=element('td');num.append(jump);
        const statement=element('td',frame.code);statement.title=frame.code;
        row.append(num,element('td',frame.line),statement);
        for(const name of names){
          const value=own(frame.values,name)?describe(frame.values[name]):'—';
          const cell=element('td',value,changed.has(name)?'dr-set':'');cell.title=value;
          row.append(cell);
        }
        return row;
      });
      history.querySelector('tbody').replaceChildren(...rows);
      history.scrollTop=0;history.scrollLeft=0;
      const final=q('output').textContent;
      q('dryOutput').textContent=final.length>1200?final.slice(0,1200)+'\n… Full output in Console':final;
      const notes=[source?(lang==='kotlin'?'Source lines appear once. No Kotlin code was executed.':
        previewLanguages.includes(lang)?'The preview renders the full document. Steps follow the source.':'No variable snapshots were available. Steps are shown in source order.'):
        sql?'Steps follow the printed output. Multi-line fields may span several steps.':
        lang==='python'?'Shows changes to simple local values, lists and tuples.':
        scriptLanguages.includes(lang)?'Shows observed assignments and loop variables. Complex operations may be skipped.':
        'Shows supported updates in main. A dot marks an unobserved array element.'];
      if(data.limited)notes.push('Recording limit reached. Later steps are omitted.');
      if(data.clipped)notes.push('Only the first '+maxItems+' array elements are shown.');
      if(data.namesLimited)notes.push('Up to '+maxNames+' variables are shown.');
      if(data.skipped)notes.push('Some expressions could not be tracked. Values reflect their last observation.');
      q('dryLimits').textContent=notes.join(' ');
      select(0,false);
      if(!document.hidden)panel.focus({preventScroll:true});
      if(!document.hidden)panel.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    }
    function play(){
      if(!recording||recording.frames.length<=1)return;
      if(timer){pause();return;}
      stopFlow();
      if(current===rows.length-1)select(0);
      q('dryPlay').textContent='Ⅱ Pause';
      timer=setInterval(()=>select(current+1),Number(q('drySpeed').value));
    }
    function jump(index){if(!recording)return;pause();select(index);}
    history.addEventListener('click',event=>{
      const row=event.target.closest('tr[data-step]');
      if(row)jump(Number(row.dataset.step));
    });
    q('dryNext').addEventListener('click',()=>jump(current+1));
    q('dryPrev').addEventListener('click',()=>jump(current-1));
    q('dryPlay').addEventListener('click',play);
    q('drySpeed').addEventListener('change',()=>{if(timer){pause();play();}});
    slider.addEventListener('input',()=>jump(Number(slider.value)-1));
    q('dryBack').addEventListener('click',()=>{pause();q('playground').scrollIntoView({block:'start'});});
    panel.addEventListener('keydown',e=>{
      if(['INPUT','SELECT'].includes(e.target.tagName)||!recording)return;
      if(['ArrowLeft','ArrowRight'].includes(e.key)){
        e.preventDefault();e.stopPropagation();jump(current+(e.key==='ArrowRight'?1:-1));
      }
    });
    document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
    q('play').addEventListener('click',pause);
    for(const id of ['dryRun','dryRecord'])q(id).addEventListener('click',()=>run(false,true));
    q('rawInput').addEventListener('input',reset);
    reset();
    return {reset,show,message,busy,pause,get requested(){return wantsDry;},set requested(value){wantsDry=value;}};
  }
  api.init=init;

})(globalThis);
