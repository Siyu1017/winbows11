import Logger from "./logger.js";
import SystemInformation from "./systemInformation";

type Option = {
    name: string;
    type: 'string' | 'number' | 'boolean' | 'null' | 'undefined' | 'array';
    value: string | number | boolean | null | undefined | [];
    configurable?: boolean;
}

const logger = new Logger({
    module: 'Options'
})
const _options: Record<string, Option> = {};

function throwErr(msg: string) {
    logger.warn(msg);
    throw new Error(msg);
}

function enable(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);

    if (!_options[name].configurable == true) {
        _options[name].value = true;
    } else {
        logger.warn(`The option '${name}' cannot be modified.`);
    }
}

function disable(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);

    if (!_options[name].configurable == true) {
        _options[name].value = false;
    } else {
        throwErr(`The option '${name}' cannot be modified.`);
    }
}

function isEnabled(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    return _options[name].value == true;
}

function isDisabled(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    return _options[name].value == false;
}

function isConfigurable(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    return _options[name]?.configurable != false ? true : false;
}

/**
 * @param {string} name 
 * @param {'boolean' | 'number' | 'string' | 'array'} type 
 * @param {boolean | number | string | array} value 
 * @param {boolean} [configurable]
 */
function create({ name, type, value, configurable = true }: {
    name: string, type: 'string' | 'number' | 'boolean' | 'null' | 'undefined' | 'array', value: string | number | boolean | null | undefined | [], configurable?: boolean
}) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    if (!['boolean', 'number', 'string', 'array'].includes(type))
        throwErr(`The option type must be one of 'boolean', 'number', 'string' or 'array'. Received: ${type}.`);
    if (name in _options)
        throwErr(`The option name already exists. Received: ${name}.`);

    if (typeof value !== type)
        throwErr(`The value type does not match the specified type. Expected: ${type}, Received: ${typeof value}.`);

    configurable = configurable != false;

    _options[name] = {
        name: name,
        type: type,
        value: value,
        configurable
    }
}

function stats(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    return _options[name] ? _options[name].value == true ? 'enabled' : 'disabled' : 'unknown';
}

function has(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    return name in _options;
}

function get(name: string) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);
    if (!has(name))
        throwErr(`Option '${name}' does not exist.`);

    return _options[name];
}

function set(name: string, value: any) {
    if (typeof name !== 'string')
        throwErr(`The option name must be of type string. Received: ${Object.prototype.toString.call(name)}.`);

    if (_options[name].configurable === false)
        throwErr(`Option '${name}' is not configurable.`);
    if (_options[name].type !== typeof value)
        throwErr(`The value type does not match the specified type. Expected: ${_options[name].type}, Received: ${typeof value}.`);

    return _options[name].value = value;
}

const options = {
    enable, disable, isEnabled, isDisabled, isConfigurable, create, stats, has, get, set
}
const IsDevelopment = SystemInformation.mode === 'development';

/**
 * name: string ( <scope>.<module>.<option|feature> )
 * enabled: boolean ( the default value is false )
 * configurable: boolean ( the default value is true )
 */

//================ Global ================\\
options.create({ name: 'Global.Options.EmitWarning', type: 'boolean', value: IsDevelopment });


//================== OS ==================\\
options.create({ name: 'OS.ModuleManager.EmitWarning', type: 'boolean', value: IsDevelopment });
options.create({ name: 'OS.Viewport.StretchMode', type: 'boolean', value: true, configurable: false });

// The devtool will always be enabled once the current environment is in development mode
options.create({ name: 'OS.Devtool.Enabled', type: 'boolean', value: IsDevelopment, configurable: false });
options.create({ name: 'OS.Network.Enabled', type: 'boolean', value: true });
options.create({ name: 'OS.Network.UseCache', type: 'boolean', value: navigator.onLine != true || (window as any).needsUpdate == false && (window as any).modes?.dev == false });


//============== Resources ===============\\
options.create({ name: 'Resources.IntegrityCheck.Enabled', type: 'boolean', value: true });
options.create({ name: 'Resources.IntegrityCheck.OverrideLocalCriticalResources', type: 'boolean', value: IsDevelopment });


//============= File System ==============\\
options.create({ name: 'FS.Journaling.Enabled', type: 'boolean', value: false, configurable: true });


//================ System ================\\
// If enabled, a warning will be triggered whenever a deprecated API is used
options.create({ name: 'System.AppRegistry.EmitWarning', type: 'boolean', value: IsDevelopment });


//=============== Explorer ===============\\
options.create({ name: 'Explorer.CommandExecutor.ExtractFromURL', type: 'boolean', value: true });
options.create({ name: 'Explorer.CommandExecutor.SafeMode', type: 'boolean', value: false });
options.create({ name: 'Explorer.CommandExecutor.SkipWarning', type: 'boolean', value: false });
options.create({ name: 'Explorer.Copilot.Enabled', type: 'boolean', value: false, configurable: false });

// TODO: 

export { options as SystemOption };
export default options;
