output "instance_id" {
  description = "EC2 instance ID running the HRA Citas V2 Docker stack."
  value       = aws_instance.app.id
}

output "instance_type" {
  description = "EC2 instance type deployed."
  value       = aws_instance.app.instance_type
}

output "ssm_connect_command" {
  description = "Zero-SSH administrative shell command via AWS SSM Session Manager."
  value       = "aws ssm start-session --region ${var.aws_region} --target ${aws_instance.app.id}"
}

output "s3_backup_bucket" {
  description = "Private encrypted S3 bucket receiving daily PostgreSQL backups."
  value       = aws_s3_bucket.backups.bucket
}

output "public_url" {
  description = "Public HTTPS URL fronted by Cloudflare Edge + Cloudflare Tunnel."
  value       = "https://${var.domain_name}"
}

output "bootstrap_log_command" {
  description = "Command inside SSM session to watch initial cloud-init deployment progress."
  value       = "sudo tail -f /var/log/hra-bootstrap.log"
}
