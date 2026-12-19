import ClipperPanel from './components/ClipperPanel.vue';
import { setPluginContext } from './api';
import './styles.css';

export function activate(ctx) {
  setPluginContext(ctx);

  ctx.panels.registerGlobal({
    id: 'mir-clipper',
    label: 'Clip',
    subtitle: '网页剪藏',
    icon: '📎',
    order: 45,
    component: ClipperPanel
  });

  if (ctx.commands?.register) {
    ctx.commands.register({
      id: 'mir-clipper.open',
      label: 'Clip: 打开网页剪藏面板',
      run: () => {
        ctx.panels.activateGlobal('mir-clipper');
      }
    });
  }

  ctx.logger.info('mir-clipper renderer plugin activated');
}

export function deactivate() {
  setPluginContext(null);
}
